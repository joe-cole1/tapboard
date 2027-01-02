# ADR-0010: Open Connectors — Canonical Readings, Three-Layer Mapping, and Unified Connector UI

- Status: Accepted
- Date: 2026-12-29
- Audited baseline: `main` @ `2f41aaee4f8e243c41935b5ea6e5463cd16d7d23` (`package.json` `1.1.0`, `CURRENT_SCHEMA_VERSION = 6`)
- Amends: [ADR-0004](0004-canonical-telemetry-and-pour-detection.md), [ADR-0005](0005-integrations-events-and-bounded-outbox.md), [ADR-0007](0007-outbound-delivery-workers-and-discord-webhook-format.md), and [docs/telemetry-clients.md](../telemetry-clients.md)
- Implementation roadmap: [docs/v3-preact-roadmap.md](../v3-preact-roadmap.md)

## Context

Tapboard's goal at its hardware and integration edges is **any input → any canonical data → any output** by configuration alone whenever the underlying transport already exists—without writing provider-specific code for every new scale, flow meter, temperature probe, CO₂ monitor, or REST/webhook destination.

A codebase audit at `2f41aaee` shows Tapboard has already built roughly 80% of the backend foundation for this goal:

- **Flow sensors & dual-source arbitration already exist:** `src/features/telemetry/flow-detector.ts` detects pours from cumulative `dispensed_volume`, and `src/features/telemetry/detector-service.ts` already implements **"Flow pours, scale truth"** (flow meter records pours, scale owns remaining level; flow-only taps subtract recorded pours from keg capacity).
- **Declarative inbound mapping already exists:** `src/features/signals/mapping.ts` already maps arbitrary JSON/MQTT/HA/polling fields to `total_weight`, `remaining_volume`, `fill_percentage`, `temperature`, `pressure`, `dispensed_volume`, `pulses` (with volume-per-pulse `scale`), and `flow_rate`, targeting either a `tapNumber` or standalone `equipment` (such as a CO₂ tank or keezer probe with no tap).
- **Outbound live state, named fields, templates, and custom headers already exist:** `src/features/outbound/messages.ts` (`TapStateMessage`, `EquipmentStateMessage`), `src/features/outbound/template.ts` (declarative `{{field}}` JSON templates with Mystery redaction), `src/features/outbound/live-state.ts`, and Home Assistant custom static/secret headers (`src/features/outbound/outbound-validation.ts`, `src/features/outbound/transports/home-assistant.ts`).
- **Declarative-only security boundary already aligns with `CLAUDE.md`:** `CLAUDE.md` already endorses _"Flexible edges: any device can supply data and any destination can receive it"_ while prohibiting **runtime third-party code loading**. That security invariant is **preserved, not weakened**, by this ADR.

### Remaining Architectural Gaps This ADR Closes

1. **Unbound / Discovered Readings:** `src/features/signals/mapping.ts` currently requires every mapping row to bind immediately to an existing Tap or Equipment. Devices that connect before the operator binds them cannot surface live unassigned channels cleanly, nor can canonical readings target a specific `keg` or `line` or carry explicit `channel` / `quality` metadata.
2. **Fragmented Layering & UI:** Inbound telemetry sources, signal field mappings, tap authority selection, equipment bindings, and outbound destinations are spread across separate Admin pages and slightly different mental models instead of one explicit **Transport → Mapping → Binding** pipeline with a single Connector UI, live payload inspector, and Test button.
3. **Outbound REST API Ergonomics (e.g., Taplist.io):** `src/features/outbound/transports/webhook.ts` hardcodes `method: "POST"` and a single static URL path, preventing purely declarative configuration for single-request REST endpoints that require `PUT`/`PATCH` or a tap-numbered path segment (e.g., `/taps/{{tap.number}}/current-keg`).
4. **Canonical Detector Input Contract:** Before `client/` imports pure `src/shared/telemetry/` diagnostics ([ADR-0009](0009-vite-preact-frontend-and-json-api.md)), the canonical reading shape entering `detector.ts` and `flow-detector.ts` must be explicitly frozen.

## Decision

Tapboard formalizes an **Open Connectors** contract across three strictly separated declarative layers—**Transport**, **Mapping**, and **Binding**—governed by one compiled connector registry (`src/features/connectors/`) and **zero runtime third-party code loading**.

### 1. Canonical Reading Model

Every inbound adapter normalizes raw device data into one canonical `CanonicalReading` structure (defined in `src/shared/telemetry/reading.ts` so server and client diagnostics share the exact type):

```ts
export type ReadingQuantity =
  | "mass" // canonical unit: g  (e.g., total keg weight, CO2 tank weight)
  | "remaining_volume" // canonical unit: ml
  | "fill_ratio" // canonical unit: ratio 0..1 (from %)
  | "dispensed_volume" // canonical unit: ml (cumulative counter or pulse-converted volume)
  | "flow_rate" // canonical unit: ml_s
  | "temperature" // canonical unit: c
  | "pressure"; // canonical unit: kpa

export type ReadingQuality = "ok" | "suspect" | "stale" | "interpolated";

export type ReadingTarget =
  | { readonly kind: "unbound" }
  | { readonly kind: "tap"; readonly tapId: string }
  | { readonly kind: "keg"; readonly kegId: string }
  | { readonly kind: "line"; readonly tapId: string }
  | { readonly kind: "equipment"; readonly equipmentId: string };

export interface CanonicalReading {
  readonly sourceId: string;
  readonly channel: string; // stable logical channel key within source (e.g. "keg_1.weight")
  readonly quantity: ReadingQuantity;
  readonly unit: string; // canonical SI/Tapboard unit ("g" | "ml" | "ratio" | "ml_s" | "c" | "kpa")
  readonly value: number; // finite normalized numeric value
  readonly measuredAtMs: number; // sensor/device timestamp in epoch ms (distinct from receipt time)
  readonly receivedAtMs: number; // server receipt timestamp in epoch ms
  readonly quality: ReadingQuality;
  readonly target: ReadingTarget; // may be "unbound" until operator binds the channel
}
```

- **Unbound readings ("belongs to nothing yet"):** When a configured transport receives valid payloads containing unmapped or unbound channels, Tapboard stores only the **latest bounded sample snapshot per `(sourceId, channel)`** in an in-memory/bounded discovery buffer (capped per source and total bytes, never entering telemetry history, pours, or Activity Log) so the Connector UI's **Live Payload Inspector** lets the operator bind channels with a click instead of hand-typing JSON paths.
- **Late, Duplicate, and Out-of-Order Readings:** Preserves [ADR-0004](0004-canonical-telemetry-and-pour-detection.md)'s deterministic idempotency keys (`(source_id, client_sample_id)` or `(source_id, tap_id, measured_at_epoch_ms)` with SHA-256 semantic digest). Out-of-order samples older than the active epoch's accepted watermark or closed epoch are recorded as `ignored_out_of_order` / `quality: "stale"` without rewinding detector state or duplicating pours. Late samples within the bounded retry horizon are rejected cleanly without mutating historical pours.

### 2. Three Strictly Separated Declarative Layers

| Layer            | Responsibility                                                                                                                                                              | Examples                                                                                                                                                                | What It Never Knows                                                              |
| :--------------- | :-------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | :---------------------------------------------------------------------------------------------------------------------------------------------------------------------- | :------------------------------------------------------------------------------- |
| **1. Transport** | How bytes arrive or leave, authentication, SSRF/origin pinning, retries, backpressure                                                                                       | Inbound: Tapboard Telemetry HTTP, JSON Webhook, JSON Polling, Home Assistant WS, MQTT subscribe. Outbound: Webhook HTTP, Home Assistant WS, MQTT publish, Read API key. | What a JSON field means, which Tap/Keg/Tank it measures, or calibration factors. |
| **2. Mapping**   | Declarative extraction, unit conversion, linear calibration (`value * scale + offset`), pulse-to-volume conversion, timestamp extraction, outbound JSON templates & filters | JSON path selector (`a.b[0].c`), `pulses → dispensed_volume` (`scale = ml_per_pulse`), `lb → g`, `°F → °C`, `psi → kPa`, `{{beverage.name}}` outbound templates.        | Network credentials, socket handling, or domain persistence.                     |
| **3. Binding**   | Attaching a mapped `(sourceId, channel)` to a domain target and choosing tap authority                                                                                      | Bind channel to `tap`, `keg`, `line`, `equipment` (e.g., CO₂ tank, keezer), or leave `unbound`; ordered authority list per Tap role (`level`, `flow`, `temperature`).   | Transport protocol or raw JSON syntax.                                           |

### 3. Flow Meters, Scales, and Dual-Source Arbitration

Formalizes and locks the existing production behavior in `src/features/telemetry/flow-detector.ts` and `src/features/telemetry/detector-service.ts`:

- **Raw-pulse flow meters:** A Mapping rule with input kind `pulses` (cumulative count or per-packet pulse delta) converts pulses to canonical `dispensed_volume` (`ml`) using declarative `ml_per_pulse` calibration (`scale`). Cumulative counter resets/rollovers are detected cleanly by `flow-detector.ts` without emitting phantom negative or giant pours.
- **Volume pulses → Pours:** `flow-detector.ts` groups contiguous increases in `dispensed_volume` into an active pour session and emits a completed pour once flow quiesces past the configured settle window (or when an epoch closes mid-pour), discarding sub-minimum noise drips.
- **Dual-source arbitration (Scale + Flow Meter on one Tap):**
  - **Flow meter owns pours:** When a Tap has an active `flow` authority, only `flow-detector.ts` records completed pours (scales still run warnings/arbitration, never double-recording pours).
  - **Scale owns remaining level:** When a Tap has an active `level` authority, the scale remains ground truth for remaining volume/percentage.
  - **Flow-only Tap (no scale):** Remaining volume derives from keg fill start volume minus recorded pours so dashboards, forecasts, and low-keg alerts work identically.
  - **Failover:** Each Tap role (`level`, `flow`, `temperature`) maintains an ordered list of bound inputs with [ADR-0004](0004-canonical-telemetry-and-pour-detection.md)'s stale failover and 5-minute steady return hysteresis; authority never switches mid-pour.

### 4. Outbound Live State, Named Events, and Declarative REST Support

- **Rich named payloads:** Both discrete events (`events/` → transactional SQLite outbox) and live state updates (`outbound/live-state.ts` → `tapboard.state` / HA `tapboard_state` / MQTT retained topics) include human-useful fields (`tap.number`, `tap.name`, `beverage.name`, `beverage.style`, `beverage.abv`, `level.percent`, `level.remaining_ml`, `temperature_c`, `equipment.name`, `line_cleaned_at`)—never raw opaque IDs alone.
- **Declarative REST Webhook Extensions (PR 1):** To support single-request REST destinations such as Taplist.io without writing provider-specific code, `src/features/outbound/transports/webhook.ts` adds two small, generic declarative options:
  1. **Configurable HTTP method:** `POST` (default), `PUT`, or `PATCH`.
  2. **Path-only URL template placeholders:** Allows safe interpolation of verified scalar tokens (e.g., `{{tap.number}}`, `{{equipment.slug}}`) **strictly inside URL path segments** (`encodeURIComponent`, rejecting `/` and `..`). Placeholders are **forbidden** in `scheme`, `host`, or `port` so origin-bound credential scoping (`ADR-0007` #141) and SSRF DNS pinning remain 100% invariant.
- **Explicit Cost-vs-Value Boundary (Owner-Locked):** Multi-step stateful provider sync (creating/matching remote beer catalog records, syncing external UUID tables, OAuth token refresh loops—such as full two-way Taplist.io menu catalog management) is intentionally out of scope inside Tapboard. Per `CLAUDE.md`, Tapboard provides clean single-request outbound webhooks/MQTT/HA + authenticated `/api/v1/state` read keys; multi-step external orchestration belongs in Home Assistant, n8n, or Node-RED.

### 5. Unified Connector UI & Automatic Migration

- **Single Connector UI (PR 4.6 — Hardware & Settings):** Consolidates all inbound transports, outbound destinations, field mappings, target bindings, and Tap authority order into one consistent UI featuring:
  - **Live Payload Inspector:** Lists the fields of the last message an inbound source received, with each one's type, number and time, so the operator can click a field to map and bind it. It is not the raw payload: Tapboard keeps field names, types and numbers in memory and never a text value, so a text field shows only as "text". Home Assistant reports one value per sensor, so its sensors are found by name instead. Outbound, **Message format** previews what would be sent, from made-up data.
  - **Which device decides:** a connection's page lists the Taps and, for each, the device that decides the level, the temperature and the pours. It saves through the same action as the Tap's Sensors tab.
  - **One-Click Test Button:** Exercises inbound polling/connection checks or sends a non-queued `connection.test` outbound probe with immediate, plain-English diagnostic output.
- **Automatic Non-Breaking Migration (PR 1):** Existing `telemetry_sources`, `signal_mappings`, `equipment`, `tap_telemetry_authorities`, and `outbound_destinations` rows migrate forward automatically via an append-only SQLite migration (with zero credential loss and zero manual reconfiguration required). Existing `/api/v1/telemetry`, `/api/v1/webhooks`, `/api/v1/state`, and outbound event envelope `schema_version: 1` remain backward-compatible.

### 6. Security, Privacy, and Workspace Invariants

- **Declarative only:** Zero uploaded scripts, zero remote code loading, zero arbitrary expression eval (`Function`/`eval`), zero arbitrary Home Assistant service calls.
- **Credential protection:** Secrets remain encrypted/hashed at rest, bound strictly to the entered `(transport, scheme, host, port)` origin, redacted from logs/errors/inspectors, and never returned after entry.
- **SSRF & network safety:** Outbound destinations pin validated DNS answers per attempt, block loopback/link-local/multicast/metadata addresses (private LAN allowed only when explicitly opted in per destination), and follow zero redirects.
- **Mystery redaction:** Outbound events, live state, and templated payloads redact Mystery-hidden beverage fields by default unless the operator explicitly enables `showMysteryNames` for that specific destination.
- **Live / Simulation isolation:** Simulation sensors and outbound tests run strictly against the Simulation database and **never** emit live network deliveries or contaminate Live readings/pours.

---

## Acceptance Scenarios Verification Matrix

Every scenario below MUST pass via **configuration alone** (zero custom device code) and be backed by automated tests in PR 1 / PR 4.6. All eight pass. The table shows where each started, and the list after it names its tests.

| Scenario                                          | Current `main` (`2f41aaee`) Status                                                                                                               | PR 1 / PR 4.6 Completion Requirement                                                                                                                                                                                          |
| :------------------------------------------------ | :----------------------------------------------------------------------------------------------------------------------------------------------- | :---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **a. New keg scale with a different JSON format** | **Mostly works** via `json-webhook` / `json-polling` + `signals/mapping.ts`                                                                      | PR 1 adds unbound payload capture so the PR 4.6 Live Payload Inspector discovers fields automatically before binding.                                                                                                         |
| **b. Raw-pulse flow meter**                       | **Already supported** (`metric: "pulses"` + `scale` in `signals/mapping.ts` → `flow-detector.ts`)                                                | Verify cumulative + delta pulse modes and counter-reset safety under canonical `CanonicalReading` + add E2E config test.                                                                                                      |
| **c. CO₂ tank scale with no tap**                 | **Already supported** (`equipment` target + `total_weight` / `pressure` in `signals/mapping.ts` + `equipment/` health)                           | Expose cleanly in unified Connector UI binding (`target.kind = "equipment"`), plus unbound discovery before equipment creation.                                                                                               |
| **d. Temperature or pressure sensor**             | **Already supported** (`temperature` / `pressure` mapped to Tap or Equipment)                                                                    | Support `line` target binding and explicit `quality` metadata; verify °F/°C and psi/bar/kPa unit conversions.                                                                                                                 |
| **e. Scale + flow meter on one tap**              | **Already supported** (`detector-service.ts`: flow owns pours, scale owns remaining level)                                                       | Surface explicit dual-authority role assignment & live health status in unified Connector UI + lock regression tests.                                                                                                         |
| **f. Late, duplicate, and out-of-order readings** | **Already supported** (ADR-0004 idempotency receipts + epoch watermarks)                                                                         | Lock explicit `CanonicalReading` watermark behavior and `quality: "stale"` tagging across both scale and flow paths.                                                                                                          |
| **g. Taplist.io output**                          | **Partially supported** (secret headers + JSON templates + live state exist, but `webhook.ts` hardcodes `POST` and static URL)                   | PR 1 adds `PUT`/`PATCH` HTTP method + path-only `{{tap.number}}` URL placeholder support so Taplist.io keg-level updates work purely by configuration. Stateful multi-step catalog sync stays out of scope (HA/n8n/Node-RED). |
| **h. Home Assistant output with custom headers**  | **Already works** (verified: `connections.ts:1488-1501`, `outbound-validation.ts:614-640`, `home-assistant.ts:61-68,612` do NOT drop HA headers) | Preserve full static + secret header support in the unified PR 4.6 Connector UI and add an explicit integration + E2E regression test asserting headers arrive on HA WebSocket upgrade and survive settings edits.            |

Tests, by scenario:

- **a, c:** `test/open-connectors.test.ts`, with `test/e2e/admin-connections.spec.ts` and `test/e2e/equipment.spec.ts`
- **b:** `test/open-connectors.test.ts` and `test/e2e/json-webhook.spec.ts`
- **d, f:** `test/open-connectors.test.ts`
- **e:** `test/open-connectors.test.ts` and `test/e2e/admin-connections.spec.ts`
- **g:** `test/outbound-live-state.test.ts` and `test/e2e/admin-connections.spec.ts`
- **h:** `test/e2e/home-assistant-sensors.spec.ts`

## Consequences

- Adding new scales, flow meters, temperature/pressure probes, CO₂ sensors, or single-request REST outputs requires configuration only—never custom backend code.
- `src/shared/telemetry/reading.ts` locks one canonical input shape for both server ingestion and browser Pour-Replay diagnostics.
- Preserves Tapboard's core simplicity and security boundaries: no dynamic plugin runtime, no arbitrary scripting, and no stateful third-party catalog sync engines inside Tapboard.
