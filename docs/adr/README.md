# Tapboard v2 architecture decision records

These records explain the decisions behind the v2 rebuild. They are background, not requirements: the code is the source of truth, [`docs/architecture.md`](../architecture.md) describes the current design, and a decision can be revisited when the code calls for it.

- [ADR-0001](0001-clean-rebuild-modular-monolith-native-typescript.md) — clean rebuild, modular monolith, native TypeScript, and repository strategy
- [ADR-0002](0002-core-domain-and-sqlite-ownership.md) — Beverage, Physical Keg, Fill, Tap, and normalized SQLite ownership
- [ADR-0003](0003-node-http-eta-ssr-and-sse.md) — Node HTTP, Eta SSR, progressive enhancement, DTOs, and SSE
- [ADR-0004](0004-canonical-telemetry-and-pour-detection.md) — canonical telemetry, epochs, idempotency, and pour detection
- [ADR-0005](0005-integrations-events-and-bounded-outbox.md) — integration boundaries, events, and bounded outbox delivery
- [ADR-0006](0006-security-authentication-and-degraded-operation.md) — authentication, CSRF, API keys, encrypted secrets, and degraded operation
- [ADR-0007](0007-outbound-delivery-workers-and-discord-webhook-format.md) — outbound workers, immutable destination versions, bounded webhook formats, and delivery failure semantics
- [ADR-0008](0008-built-in-simulation-workspace.md) — built-in simulation, isolated saved data, real telemetry processing, and workspace transitions
- [ADR-0009](0009-vite-preact-frontend-and-json-api.md) — Vite 8, Preact 11 frontend, JSON APIs, and strict CSP
- [ADR-0010](0010-open-connectors.md) — Open Connectors: canonical readings, three-layer mapping, and unified connector UI
- [ADR-0011](0011-guided-first-time-setup-auth-and-device-pairing.md) — _(proposed, targeting `v3.1.0` & `v3.4.0`)_ Guided first-time setup, password auth, managed key bootstrap, and device pairing

The rebuild's original planning and acceptance documents are archived under [`docs/history/rebuild`](../history/rebuild/). The `v3.0.0` execution roadmap lives in [`docs/v3-preact-roadmap.md`](../v3-preact-roadmap.md).
