# Tapboard flavor v5 and guided tasting

## 1. Start here in a new chat

This is the approved engineering guide, revision 2 with the final PR 4 and PR 5 clarifications. It describes the **target**. [Flavor model](flavor-model.md) describes today's implementation. Use the actual code, current migration ledger and merged PRs to determine progress. The reviewed base is [24d90bf](https://github.com/joe-cole1/tapboard/commit/24d90bf21c3fe0fb297567711f3ed64b39f5b402). Keep this guide in the repository and update the handoff table with each change.

| Order | Deliverable                                                        | Handoff state                                                                |
| ----- | ------------------------------------------------------------------ | ---------------------------------------------------------------------------- |
| 1     | Dose integrity, aggregation, bounds, provenance and properties     | Implemented on `fix/flavor-evidence-integrity` for review. Runtime stays v4. |
| 2     | Pure recipe evidence v5, normalization and calculations            | Next after PR 1 review. No public cutover.                                   |
| 3     | Offline BJCP artifact, 28 coaching overlays and aliases            | Planned                                                                      |
| 4     | SQLite migration 2, revision repository, legacy adoption           | Planned                                                                      |
| 5     | Attention, backend deck, preview, submissions, calibration queries | Planned                                                                      |
| 6     | Guided tasting UI, manual parity, assignment prompts               | Planned                                                                      |
| 7     | Public Story cutover and breaking JSON replacement                 | Planned                                                                      |
| 8     | Calibration report UI, corpus, docs and release checks             | Planned                                                                      |

Before continuing, inspect the active branch, working tree and upstream PR status. Read the corresponding row and acceptance checks below. Keep each change independently testable. Report test results and explain corpus changes before advancing to the next PR. The first PR intentionally leaves the existing style fallback, eight-axis UI, measured/estimated gravity curves and v4 API in place until their replacements land.

### Decisions that supersede earlier drafts

- Public flavor uses evidence plus brewer confirmation. BJCP is strictly an Admin coach. No automatic style blending. A style-only change must have zero effect on the automatic public flavor payload.
- Story only. Leave dashboard tiles alone. One consolidated profile, individual provenance labels, five segments and a text label. Omit unknowns. Replace old JSON fields outright.
- Owner confirmation is beverage-wide, including all later fills. Tap, fill and assignment are the historical context for an observation. A custom fill is the comparison unit for analysis.
- A reviewed descriptor **set** is authoritative, even when empty. Never pad it with estimated candidates. Skip preserves existing answers and dates. Clear is explicit. Private text never goes public.
- Disable relative gestures without an anchor. Disable outward endpoint gestures and out-of-range deep gestures. Do not clamp. Prior ratings are muted reference marks only.
- Keep a separate re-taste reminder on new assignments of confirmed beer. Acknowledging an existing tasting does not create an agreement.
- Legacy 0–10 overrides are retained solely for Admin review/adoption after cutover. No invented tasting dates.
- Detached edits and adoption support an all-null tap context and nullable deck fingerprint. Detached custom beverage-only observations cannot enter batch calibration statistics.
- Compare the first comparable answer per batch and axis. A gap of at least two stops is a major miss, irrespective of gesture or pill input. Report later observations separately.
- No production packages, third-party runtime calls, automatic learning, tasting panels, mash-temperature inference or titratable-acidity workflow.

## 2. Repository map and boundaries

Read [architecture](architecture.md) and the repository's development instructions. This is a Node 24 ESM application using TypeScript type stripping, the built-in HTTP server and exact-match router, Eta SSR and progressively enhanced browser JS. It has no Express router. Use the native route registration, authenticated Admin context, Origin/CSRF validation, body limits, error mapping and post-commit observers.

| Area       | Existing starting point                                                                                                     | Ownership                                                                       |
| ---------- | --------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------- |
| Inputs     | `src/features/beverages/{brewing-types,brewing-inputs}.ts`, `brewfather/{brewing,sanitizer}.ts`, `recipe-files/beerjson.ts` | Bounded provider normalization, units, snapshots and provenance                 |
| Evidence   | `src/features/story/flavor/{engine,features,catalog,catalog-data,math}.ts`                                                  | Pure deterministic transformation, no DB, network, clock, style or owner input  |
| Projection | `src/features/story/{profile,service,types,radar}.ts`                                                                       | Effective scalar overrides, evidence plus owner observations, disclosure policy |
| Tasting    | New `src/features/tasting/`                                                                                                 | Revision repository, coach, signals, deck, submissions and reporting            |
| Admin      | `src/features/web/admin/{taps,overview,beverages,beverage-detail,beverage-presentation,flavor-notes}.ts`, `views/admin/`    | Form parity, prompts, badges, coaching                                          |
| Public     | `src/features/web/public-routes.ts`, `views/public/story.eta`                                                               | Render a pre-redacted profile, no model or benchmark logic in templates         |
| Runtime    | `src/application.ts`, `src/infrastructure/database/migrations.ts`                                                           | Composition, invalidations, append-only schema                                  |

Beverages supplies normalized inputs. Story computes evidence without invoking Tasting. Tasting consumes pure evidence and a separate Admin style match. Inject the confirmation reader into Story at the application boundary. Avoid a Story ↔ Tasting service dependency cycle. Keep shared data contracts free of runtime imports. Domain SQL belongs in feature repositories. Only the existing connection imports better-sqlite3.

The current Story service applies presentation overrides, recomputes attenuation when gravities change, and restores presentation style even when the no-recipe helper omitted it. Strip style from the pure engine's input/fingerprint. Feed it separately to the coach. Keep the input snapshot, automatic evidence, current owner answers and effective public projection distinct. No effective flavor values are persisted as source facts.

## 3. PR 1 — evidence integrity in v4

Reproduce via the actual sanitizer and envelope reader using `evaluateFixture` as well as direct normalized tests. Keep raw row counts and source paths for coverage. Ingredient evidence must be independent of how an equivalent quantity is split across accepted rows.

- Explicit zero mass contributes nothing. Missing or non-mass amounts, missing thresholds or unusable volume supply presence only. Do not assign the former 1.5 fallback. Known partial mass is a minimum, never a complete dose. No package-to-grams or liquid-to-mass guesses.
- Resolve first, combine equivalent products by role, normalized identity/supplier/code, family, classification, form and preparation. Keep distinct concentrations and stages separate. Sum mass and percentage independently. Maintain all contributing source paths. Keep provider collection limits and completeness checks on raw rows.
- Use positive complete masses or complete percentages totaling 100 ± 0.5%, with the existing processing/fruit rescaling. Require 85% classified and no combined unresolved product above 5%. Total unsupported extract above 5% blocks malt and roast. Total acidulated malt above 3% prevents an absence conclusion. Honey and maple start at 4%, molasses/treacle at 1%. Distinct yeast strains retain their own words. Repeating one strain never multiplies its salience. Hop contributions stay stage-specific.
- Use finite 0 < L ≤ 10,000 everywhere. Preserve the internal lactose floor as a lower bound with its own dose and volume references. With no independent finish proxy, omit sweetness and finish even if a style supplies a v4 fallback. Do not attribute the floor to FG. Retain source references for measured, estimated or target gravity, attenuation candidate, IBU, ABV, grist and dose calculations actually used.
- Never compare raw fingerprints or evidence row numbers for semantic split invariance. Compare numeric results, support, labels, rank and availability. Distinct physical inputs can legitimately produce distinct source hashes.

Reviewed baseline: 61 batches + 46 saved recipes. The standard report excludes descriptor lists. Compare those separately by fixture ID. In PR 1 the affected fixtures are B002, B005, B010, B029, B046, B059, R033, R034, R041 and R045. Their item-count or teaspoon doses lose automatic words. Other previously eligible candidates may move into the v4 six-word shortlist. See the PR checks for the exact comparison.

## 4. PR 2 — engine contracts and calculation rules

The following are intended TypeScript contracts. Keep the enums, discriminants and null semantics stable. Bind recipe and coaching code to one shared scale registry. Retain precise internal values for calculation. Round only for presentation.

```ts
type Stop = 0 | 1 | 2 | 3 | 4;
type CoreAxis = "bitterness" | "body" | "finish";
type TastingAxis = CoreAxis | "hopAroma" | "roast" | "tartness";
type RecipeAxis = "bitterness" | "hopLoading" | "roast";
type ScalarOrigin =
  | "batch_measured"
  | "batch_reported"
  | "batch_calculated"
  | "batch_estimate"
  | "recipe_target"
  | "operator_override"
  | "derived";
type EvidenceReason =
  | "supplied_ibu"
  | "bugu_balance"
  | "rbr_balance"
  | "measured_fg"
  | "estimated_fg"
  | "target_fg"
  | "reported_attenuation"
  | "recipe_attenuation"
  | "lactose_floor"
  | "classified_grist"
  | "weighted_roast"
  | "weighted_hop_dose"
  | "ingredient_identity"
  | "recorded_process"
  | "finished_acidity"
  | "brewer_confirmation";
interface EvidenceRef {
  reason: EvidenceReason;
  sourcePath: string | null;
  origin: ScalarOrigin | null;
  ingredientKey?: string;
}
interface EvidenceMeta {
  refs: readonly EvidenceRef[];
  limitations: readonly string[];
}
type Estimate =
  | { kind: "unknown"; reason: string }
  | { kind: "lower_bound"; minimum: number; unit: "proxy_0_5" | "g_per_l"; evidence: EvidenceMeta }
  | { kind: "band"; stop: Stop; evidence: EvidenceMeta }
  | { kind: "range"; low: Stop; high: Stop; evidence: EvidenceMeta }
  | { kind: "confirmed"; stop: Stop; tastedAt: string; revisionId: string };
type RecipeEstimate = Exclude<Estimate, { kind: "confirmed" }>;
type ConfirmedEstimate = Extract<Estimate, { kind: "confirmed" }>;
type CharacterFamily = "hop" | "malt" | "yeast" | "fruit" | "spice" | "smoke" | "barrel";
interface CharacterCandidate {
  id: string;
  label: string;
  family: CharacterFamily;
  source: "ingredient" | "process";
  expression: "potential" | "recorded";
  salience: number | null;
  evidence: EvidenceMeta;
  publicEligible: boolean;
}
type PresenceSignal =
  | { kind: "souring_detected"; evidence: EvidenceMeta }
  | {
      kind: "expressive_yeast" | "unknown_dose_adjunct";
      ingredientKey: string;
      evidence: EvidenceMeta;
    };
interface RecipeEvidenceV5 {
  modelVersion: "recipe-flavor-5";
  catalogVersion: string;
  fingerprint: string;
  applicable: boolean;
  estimates: Readonly<Record<RecipeAxis, RecipeEstimate>>;
  balance: {
    ibu: number | null;
    gravityUnits: number | null;
    apparentAttenuation: number | null;
    buGu: number | null;
    rbr: number | null;
    method: "rbr" | "bugu" | "ibu" | "unknown";
  };
  context: {
    fg: number | null;
    lactoseGPerL: number | null;
    sweetnessFloor: RecipeEstimate;
    weightedHopGPerL: number | null;
    dryHopGPerL: number | null;
    weightedRoastPercent: number | null;
    flakedOatsPercent: number | null;
    wheatPercent: number | null;
    sulfateMgL: number | null;
    chlorideMgL: number | null;
    sulfateChlorideRatio: number | null;
    carbonationVolumes: number | null;
    servingTemperatureC: number | null;
    finishedPh: number | null;
  };
  candidates: readonly CharacterCandidate[];
  signals: readonly PresenceSignal[];
  diagnostics: readonly string[];
}
```

For unknown and lower-bound states never infer a midpoint, a public stop, absence or an Agree anchor. Ranges require low < high. Keep unsupported ranges Admin-only until a public range representation is explicitly introduced. Never convert missing into zero. No confidence percentages. Preserve manual zero.

### Canonical stop labels

| Axis        | 0          | 1      | 2        | 3           | 4         |
| ----------- | ---------- | ------ | -------- | ----------- | --------- |
| Bitterness  | Very Low   | Low    | Moderate | High        | Assertive |
| Body        | Very Light | Light  | Medium   | Medium-Full | Full      |
| Finish      | Bone Dry   | Dry    | Balanced | Off-Dry     | Sweet     |
| Hop loading | None       | Low    | Moderate | High        | Very High |
| Hop aroma   | None       | Subtle | Moderate | Pronounced  | Saturated |
| Roast       | None       | Hint   | Moderate | Strong      | Intense   |
| Tartness    | None       | Crisp  | Moderate | Tart        | Puckering |

### Balance and dose rules

1. Validate OG (1, 1.200], FG [0.980, 1.060], ABV [0, 25], IBU [0, 200] and liters (0, 10,000]. Operator override by presence wins, including null suppression. Maintain measured versus target provenance. No fallback from bottling volume, display density or unrelated temperature/pH.
2. GU = 1000 × (OG − 1). Require GU ≥ 10. BU:GU = IBU / GU. ADF = (OG − FG) / (OG − 1), expressed as a fraction. For 0 ≤ ADF ≤ 1.50 compute RBR = BU:GU × (1 + ADF − 0.7655). See [Brewfather](https://docs.brewfather.app/recipes/designer/relative-bitterness-ratio). Valid below-water FG is allowed. Absent or implausible ADF uses BU:GU. Missing/unstable OG uses coarse IBU potential. Missing IBU yields unknown. Attenuation fallbacks remain separate context. Remove both v4 subtraction masks.
3. For RBR or BU:GU the lower boundaries of stops 1–4 are 0.25, 0.45, 0.70, 1.00. For IBU-only they are 10, 20, 40, 65. Values below the first boundary use stop 0. Unconfirmed label is always **Bitterness potential**. Show the balance method and source quality without raw paths. These are provisional ordinal heuristics, not sensory calibration.
4. Hop exposure E = Σ(grams × stage weight) / L. Preserve H = 5 × (1 − exp(−E/5)). Stage weights: dry 1, whirlpool 0.6, first wort 0.02, mash 0. Boil minutes 0/5/10/20/30/60 use 0.50/0.25/0.15/0.06/0.03/0.02, linearly interpolated and endpoint-clamped. No contact-day multiplier. Require complete defensible timing, dose, conventional form and liters. Unknown identity may retain loading. Unsupported concentrates never impersonate pellets. Partial schedules can only provide Admin bounds. E = 0 is None, (0,1.5) Low, [1.5,4) Moderate, [4,8) High, ≥8 Very High.
5. Actual conventional dry-hop grams/L > 6 triggers an Admin cue about humulinones, polyphenols, drying character and hop burn. Enable bitterness-quality controls. No numerical IBU bonus. Distinguish actual dry dose from weighted E. Hop loading is an anchor proxy for Hop Aroma, never an engine prediction of perceived aroma.
6. Roast uses 100 × Σ(fraction × class weight). Black = 1, chocolate = 0.8, dehusked = 0.35. Interpolate (0,0), (0.5,0.4), (2,1.3), (5,2.8), (10,4.2), (15,5). Stop 0 at zero, 1 above zero to <1, 2 at [1,2.5), 3 at [2.5,4), 4 at ≥4. Require complete composition for public roast. Preserve incomplete known contributions as Admin bounds only. Finished color must never enter the roast formula.
7. Retire automatic numeric malt, alcohol warmth, sweetness, body and tartness. Retain supported malt, smoke, fruit/spice, hop and yeast vocabulary as **potential**. Retain explicit barrel/process exposure under the existing disclosure rules. ABV remains a statistic. A yeast supplier's vocabulary cannot establish actual expression.
8. Lactose floor interpolation in g/L uses (0,0), (5,0.2), (10,0.4), (20,0.8), (40,1.5). Admin-only context. A minimum cannot establish dryness. No mash temperature, dextrin sweetness or TA proxy.
9. A recognized souring culture, explicit finished-beer acid, completed souring process or finished pH <3.6 triggers an Admin-only souring prompt. A culture plus low pH supports stronger explanatory wording. Fruit alone is insufficient. Never infer intensity or use water/mash pH.
10. Show sulfate and chloride concentrations together. Ratio needs both known and chloride >0. If both <25 ppm omit interpretation. Otherwise <0.67 may prompt softer-balance review, >1.5 sharper-balance review. Treat oats, wheat, lactose, carbonation and serving temperature as cues only.

### Provider compatibility

Introduce normalized snapshot payload v3 alongside the v2 reader. Do not force refresh or rewrite detached snapshots. Preserve old manual scalar and explicit-null behavior. Verify actual provider units with fixtures before admitting each field. Brewfather already retains treated ions and carbonation targets. BeerJSON currently extracts numeric carbonation and style name. Add validated style guide/code, water concentrations, finished beer pH, serving temperature and actual-versus-target metadata when genuinely available. Never treat a provider internal ID as a BJCP code, a fermentation step as serving temperature, or a target as a reading. No extra API fetch. Continue respecting provider bounds, rejection diagnostics, truncation, timeouts and privacy allowlists.

## 5. PR 3 — offline BJCP coach

Use [beerjson/bjcp-json at fe9063d](https://github.com/beerjson/bjcp-json/blob/fe9063dff1e86c3aa9d8c65a1c730b4a807e48c3/styles/bjcp_styleguide-2021.json). The inspected file has Git blob ID `9f0187271cc51ffefb798a115d1981b64f2b0d84`, 110 unique style IDs and 17 entries without numerical vitals. Categories 27 and 33 are missing. The source is attractive because its fields and units can be checked directly, without adding a runtime dependency. Record upstream license, revision, source URL, SHA-256 of downloaded bytes and generator version in a manifest. Review [BJCP use terms](https://www.bjcp.org/faq/i-want-to-use-your-style-guidelines-can-i/) separately from the repository MIT license. Preserve applicable attribution, avoid verbatim sensory narratives, examples, historical text and artwork. Use independently authored teaching material. Verify rights before bundling data or claiming permission.

Build `npm run build:bjcp-priors` as a deterministic maintainer operation. Read the pinned file locally, verify checksum, require the supported `beerjson.version` (inspected 2.01), validate `beerjson.styles`, unique canonical IDs, numeric endpoints, min ≤ max and units. Parse `style_id`, `name`, `category`, comma-separated tags, `original_gravity`/sg, `final_gravity`/sg, `international_bitterness_units`/IBUs, `color`/SRM and `alcohol_by_volume`/%. Normalize tags, deduplicate, sort and emit a compact whitelist only. Missing vitals stay null. Reject malformed or inconsistent values with a source location. Commit the generated Admin-only JSON and coverage report. Test deterministic output and absence of narrative fields. Normal application builds, CI and runtime need no network fetch.

```ts
interface NumericRange {
  min: number;
  max: number;
}
interface StylePrior {
  id: string;
  name: string;
  category: string;
  vitals: Record<"og" | "fg" | "ibu" | "srm" | "abv", NumericRange | null>;
  rbrRange: NumericRange | null;
  tags: readonly string[];
}
type StylePriorCatalog = Readonly<Record<string, StylePrior>>;
interface StyleCoachOverlay {
  aliases: readonly string[];
  bitterness?: Stop;
  body?: Stop;
  finish?: Stop;
  hopAroma?: Stop;
  roast?: Stop;
  tartness?: Stop;
  suggestedDescriptors: readonly string[];
  cues: Partial<Record<TastingAxis | "yeast", string>>;
}
```

### Derived RBR envelope

Label this as a Tapboard calculation. It is not an official BJCP vital. Evaluate valid FG/IBU endpoint combinations over the valid OG interval, including the GU guard and ADF boundaries. With x = OG − 1 and f = FG − 1, RBR is (IBU / 1000) × (1.2345 / x − f / x²). At fixed FG, include x = 2f / 1.2345 if within the domain. Check intersections of the ADF bounds with the gravity ranges. Include viable values at clipped endpoints. Store the minimum and maximum of valid results only. Missing required ranges or no admissible gravity pairs produces null. Sanity check 21A ≈ 0.59–1.36, 21C ≈ 0.31–1.07, 15B ≈ 0.56–1.30 and 16A ≈ 0.28–0.87. These loose envelopes serve as conservative prompts only.

### Initial overlay breadth

Seed `style-priors-overlay.ts` with 28 entries. The first six anchors are approved examples. The remaining IDs are the initial implementation selection to meet the 25–30 target. Review each against its reference, write original concise body/finish cues and controlled descriptor IDs, and test every alias. A missing reliable anchor requires explicit selection, never a guessed middle stop.

| ID  | Names and aliases                   | Body        | Finish   |
| --- | ----------------------------------- | ----------- | -------- |
| 21C | Hazy IPA, NEIPA, New England IPA    | Medium-Full | Balanced |
| 21A | American IPA, WCIPA, West Coast IPA | Medium      | Dry      |
| 15B | Irish Stout, Dry Irish Stout        | Light       | Dry      |
| 16A | Sweet Stout, Milk Stout             | Medium-Full | Off-Dry  |
| 10A | Weissbier, Hefeweizen               | Medium      | Dry      |
| 26C | Belgian Tripel, Tripel              | Medium      | Dry      |

Additional 22 IDs: 1B American Lager, 1C Cream Ale, 1D American Wheat Beer, 3B Czech Premium Pale Lager, 4A Munich Helles, 5D German Pils, 6A Märzen, 7A Vienna Lager, 9A Doppelbock, 11B Best Bitter, 13C English Porter, 16B Oatmeal Stout, 18A Blonde Ale, 18B American Pale Ale, 20A American Porter, 20C Imperial Stout, 22A Double IPA, 23A Berliner Weisse, 23G Gose, 25B Saison, 33A Wood-Aged Beer and 33B Specialty Wood-Aged Beer. Supply the missing Category 33 IDs as reviewed local references. Prompt for base beer character and oak versus spirit expression. Do not invent universal wood-aged vital ranges or body/finish anchors. Record missing Category 27 coverage explicitly.

Match owner-selected 2021 ID first, then verified source guide plus code, then exact normalized canonical name, then exact curated alias. Fold accents, punctuation, case and whitespace. Avoid substring and title matching. Conflicting recognized evidence without owner resolution suppresses drift and asks Admin to disambiguate. Unmatched styles still get a complete manual tasting path. Changing guide data must never affect recipe computation or public serialization.

## 6. PR 4 — persistence and beverage ownership

### Confirmation state

```ts
type BitternessQuality = "soft_juicy" | "crisp_biting" | "green_hop_burn";
type BodyTexture = "crisp" | "smooth" | "creamy" | "syrupy";
type YeastBalance = "phenolic" | "balanced" | "estery";
type YeastTag = "clove" | "peppery" | "banana" | "bubblegum" | "funk" | "clean";
interface ConfirmedValue<T> {
  value: T;
  tastedAt: string;
  revisionId: string;
}
interface BrewerConfirmed {
  axes: Partial<Record<TastingAxis, ConfirmedEstimate>>;
  bitternessQuality: ConfirmedValue<BitternessQuality> | null;
  bodyTexture: ConfirmedValue<BodyTexture> | null;
  yeastBalance: ConfirmedValue<YeastBalance> | null;
  yeastTags: ConfirmedValue<readonly YeastTag[]> | null;
  descriptorReview: "unreviewed" | "confirmed";
  descriptors: readonly ConfirmedValue<string>[];
  rejectedDescriptors: readonly string[];
  signalResolutions: Readonly<Record<string, "present" | "absent" | "acknowledged">>;
  privateNote: string | null;
}
```

The latest beverage revision is the current shared state. Each revision stores the complete effective owner state, with dates preserved per field. Store no estimated public profile. Skip leaves previous answers in the state but has null confirmed index in that session's axis observation. Clear removes the answer without creating a comparison. Descriptor review state is independent of the length of the confirmed list. Explicitly resetting descriptor review returns to the estimate path.

### Keys and contexts

- `beverage_id` owns answers across taps, split batches and later fills. Warn in Admin when a change affects multiple taps.
- On a tap, persist the three context IDs as historical facts. Check assignment/fill/beverage relationships inside the transaction. A moved keg keeps its beverage state. A reassigned tap rejects any stale open deck.
- Detached edit/adoption has all three IDs null and may omit the deck fingerprint. Never synthesize a tap. The database must reject mixed-null contexts. All guided initial/re-taste rows require complete context.
- `batch_id` groups analytics, not ownership. Use `brewfather:<hash>` over the canonical account plus upstream batch ID, including reliably retained origin for detached imports. Otherwise use `fill:<fill-id>` for genuine fills. Offline/custom edits without a genuine upstream batch or fill use `beverage:<beverage-id>`. Exclude the latter explicitly from batch SQL. Do not relabel a detached edit later to claim a comparison for an unrelated fill.
- Never expose upstream keys, internal IDs, recipe fingerprints or private notes publicly. The context IDs intentionally have no cascading FK to historical physical entities. Deleting a beverage through normal safeguards deletes its tasting data. Assignment reminder rows follow the assignment lifecycle.

### Migration 2 SQL

At the reviewed base only version 1 exists. Check the current ledger before implementation. Append `guided-tasting-revisions`, bump CURRENT_SCHEMA_VERSION and leave the shipped initial schema unchanged. The synchronous migration runner owns BEGIN, ledger entries, user_version, reference DDL comparison and rollback. The following DDL is for PR 4 only.

```sql
CREATE TABLE beverage_tasting_revisions (
  id TEXT PRIMARY KEY NOT NULL CHECK(length(CAST(id AS BLOB)) = 36),
  beverage_id TEXT NOT NULL REFERENCES beverages(id) ON DELETE CASCADE,
  revision INTEGER NOT NULL CHECK(revision >= 1),
  tap_id TEXT CHECK(tap_id IS NULL OR length(CAST(tap_id AS BLOB)) = 36),
  fill_id TEXT CHECK(fill_id IS NULL OR length(CAST(fill_id AS BLOB)) = 36),
  assignment_id TEXT CHECK(assignment_id IS NULL OR length(CAST(assignment_id AS BLOB)) = 36),
  batch_id TEXT NOT NULL CHECK(length(CAST(batch_id AS BLOB)) BETWEEN 1 AND 256),
  session_kind TEXT NOT NULL CHECK(session_kind IN ('initial','retaste','edit','legacy_adoption')),
  engine_version TEXT NOT NULL CHECK(length(engine_version) BETWEEN 1 AND 64),
  catalog_version TEXT NOT NULL CHECK(length(catalog_version) BETWEEN 1 AND 128),
  recipe_fingerprint TEXT NOT NULL CHECK(length(recipe_fingerprint) = 64),
  deck_fingerprint TEXT CHECK(deck_fingerprint IS NULL OR length(deck_fingerprint) = 64),
  engine_snapshot TEXT NOT NULL CHECK(json_valid(engine_snapshot)
    AND json_type(engine_snapshot) = 'object' AND length(CAST(engine_snapshot AS BLOB)) <= 65536),
  brewer_confirmed TEXT NOT NULL CHECK(json_valid(brewer_confirmed)
    AND json_type(brewer_confirmed) = 'object' AND length(CAST(brewer_confirmed AS BLOB)) <= 16384),
  request_id TEXT NOT NULL UNIQUE CHECK(length(CAST(request_id AS BLOB)) = 36),
  request_hash TEXT NOT NULL CHECK(length(request_hash) = 64),
  tasted_at TEXT NOT NULL,
  created_at TEXT NOT NULL,
  UNIQUE (beverage_id, revision),
  CHECK (
    (tap_id IS NULL AND fill_id IS NULL AND assignment_id IS NULL)
    OR (tap_id IS NOT NULL AND fill_id IS NOT NULL AND assignment_id IS NOT NULL)
  ),
  CHECK (session_kind IN ('edit','legacy_adoption') OR
    (tap_id IS NOT NULL AND fill_id IS NOT NULL AND assignment_id IS NOT NULL)),
  CHECK (deck_fingerprint IS NOT NULL OR
    (session_kind IN ('edit','legacy_adoption') AND tap_id IS NULL))
);
CREATE INDEX idx_tasting_revisions_batch
  ON beverage_tasting_revisions(batch_id,tasted_at,revision);
CREATE INDEX idx_tasting_revisions_tap
  ON beverage_tasting_revisions(tap_id,tasted_at);

CREATE TABLE beverage_tasting_axis_results (
  tasting_id TEXT NOT NULL REFERENCES beverage_tasting_revisions(id) ON DELETE CASCADE,
  axis TEXT NOT NULL CHECK(axis IN ('bitterness','body','finish','hopAroma','roast','tartness')),
  anchor_source TEXT NOT NULL CHECK(anchor_source IN ('engine','loading_proxy','style','none')),
  anchor_index INTEGER CHECK(anchor_index IN (0,1,2,3,4)),
  confirmed_index INTEGER CHECK(confirmed_index IN (0,1,2,3,4)),
  resolution_method TEXT NOT NULL CHECK(resolution_method IN
    ('swipe_agree','swipe_tweak','manual_override','skipped')),
  step_delta INTEGER GENERATED ALWAYS AS (confirmed_index - anchor_index) STORED,
  CHECK ((anchor_source = 'none' AND anchor_index IS NULL)
    OR (anchor_source <> 'none' AND anchor_index IS NOT NULL)),
  CHECK ((resolution_method = 'skipped' AND confirmed_index IS NULL)
    OR (resolution_method <> 'skipped' AND confirmed_index IS NOT NULL)),
  CHECK (resolution_method <> 'swipe_agree' OR
    (anchor_index IS NOT NULL AND confirmed_index = anchor_index)),
  CHECK (resolution_method <> 'swipe_tweak' OR
    (anchor_index IS NOT NULL AND abs(confirmed_index-anchor_index) BETWEEN 1 AND 2)),
  PRIMARY KEY(tasting_id,axis)
);
CREATE INDEX idx_tasting_axis_metrics
  ON beverage_tasting_axis_results(axis,anchor_source,resolution_method);
CREATE TABLE tasting_assignment_reviews (
  assignment_id TEXT PRIMARY KEY NOT NULL REFERENCES tap_assignment_lifecycles(id) ON DELETE CASCADE,
  disposition TEXT NOT NULL CHECK(disposition IN ('later','keep_prior','tasted')),
  updated_at TEXT NOT NULL
);
CREATE TRIGGER trg_tasting_no_update BEFORE UPDATE ON beverage_tasting_revisions
BEGIN SELECT RAISE(ABORT,'Tasting revisions are immutable'); END;
CREATE TRIGGER trg_tasting_result_no_update BEFORE UPDATE ON beverage_tasting_axis_results
BEGIN SELECT RAISE(ABORT,'Tasting responses are immutable'); END;
```

No backfill from v4. Preserve `beverage_sensory_overrides` as historical Admin data. Offer a labeled preview of `round(oldValue * 4 / 10)` for core values. Respect zero versus null. Require owner review before mapping sweetness to Finish or hops to Hop Aroma. Keep retired malt and warmth as reference. Adoption is excluded from calibration.

Back up and verify restore before upgrading. In tests, verify reverse-order removal of assignment reviews, axis results and revisions (their indices/triggers drop with tables) and transactional restoration of the previous ledger/user_version against the exact reference schema. Production rollback uses a verified old backup with matching binary. Preserve newer tasting data separately before rolling back if needed. Never expose downgrade SQL over HTTP.

## 7. PR 5 — attention, server deck and HTTP

### Attention and lifecycle

```ts
type AttentionReason =
  | { kind: "core_unconfirmed"; axis: CoreAxis }
  | {
      kind: "souring_detected" | "expressive_yeast" | "unknown_dose_adjunct";
      signalId: string;
      ingredientKey?: string;
    }
  | {
      kind: "style_drift";
      metric: "rbr" | "abv" | "srm";
      actual: number;
      expected: NumericRange;
      direction: "below" | "above";
      acknowledgementKey: string;
    }
  | { kind: "retaste_suggested"; assignmentId: string };
interface AttentionReport {
  applicable: boolean;
  needsAttention: boolean;
  needsCalibration: boolean;
  retasteSuggested: boolean;
  reasons: readonly AttentionReason[];
  unresolvedCoreCount: number;
  unresolvedSignalCount: number;
  styleDriftCount: number;
}
```

Evaluate every active tapped beer from current evidence, owner state and assignment disposition. Non-beer yields no beer prompts. Return distinct reasons for unconfirmed core axes, unknown-dose flavor adjuncts, souring and expressive yeast. Persist resolutions by stable semantic identity, independent of row order. Evaluate drift only on valid data and reliably matched styles. Use the actual metric and compare without display rounding. Flag below min − tolerance or above max + tolerance. At equality do not flag.

| Metric | Tolerance outside style interval                 |
| ------ | ------------------------------------------------ |
| ABV    | max(0.5 percentage points, 10% × interval width) |
| SRM    | max(2 SRM, 15% × interval width)                 |
| RBR    | max(0.10, 15% × interval width)                  |

For a 6–9% ABV and 3–7 SRM Hazy IPA range, trigger above 9.5% or above 9 SRM. Use deviations as tasting questions, never as failures. The acknowledgement key includes style code, guide edition, metric, effective value and interval. Only relevant changes reopen a prompt. Avoid hand-maintained mutable needs-attention flags.

After successful commit of assignment, replacement or move, offer **Calibrate Now (~30s)** and **Still Carbing / Later**. Never block tapping or undo a successful assignment if the user exits. Existing tapped beers at upgrade receive badges, not startup modals. Missing observations retain **Needs Tasting Calibration**. For a new assignment carrying a complete shared tasting, show **Re-taste suggested** until a tasting or **Keep prior tasting**. Keep prior closes only that assignment reminder. Saving incomplete answers leaves unresolved requirements visible. Closing an assignment expires its reminder. Keep tasting attention separate from equipment and operational health. No pour-triggered nag in the initial release.

### Deck and input contracts

```ts
type AnchorSource = "engine" | "loading_proxy" | "style" | "none";
interface TastingAnchor {
  source: AnchorSource;
  stop: Stop | null;
  label: string | null;
}
interface CardBase {
  id: string;
  recipeCues: readonly string[];
  styleCues: readonly string[];
  attentionKeys: readonly string[];
}
type TastingCard =
  | (CardBase & {
      kind: "axis";
      axis: TastingAxis;
      anchor: TastingAnchor;
      previous: ConfirmedEstimate | null;
      stops: readonly string[];
      allowQuality: boolean;
      allowTexture: boolean;
    })
  | (CardBase & {
      kind: "yeast";
      candidateTags: readonly YeastTag[];
      previous: YeastBalance | null;
    })
  | (CardBase & {
      kind: "descriptor" | "adjunct";
      descriptorId: string;
      label: string;
      candidateSource: "recipe" | "style" | "owner";
      signalId?: string;
    })
  | { id: "preview"; kind: "preview" };
interface TastingCardDeck {
  version: 1;
  tapId: string;
  assignmentId: string;
  fillId: string;
  beverageId: string;
  batchId: string;
  mode: "initial" | "retaste";
  deckFingerprint: string;
  baseRevision: number;
  recipe: RecipeEvidenceV5;
  style: StylePrior | null;
  attention: AttentionReport;
  existing: BrewerConfirmed;
  cards: readonly TastingCard[];
}
type ResolutionMethod = "swipe_agree" | "swipe_tweak" | "manual_override" | "skipped";
type AxisDecision =
  | {
      action: "confirm";
      axis: TastingAxis;
      stop: Stop;
      method: Exclude<ResolutionMethod, "skipped">;
    }
  | { action: "skip"; axis: TastingAxis; method: "skipped" }
  | { action: "clear"; axis: TastingAxis };
interface CharacterDecision {
  id: string;
  action: "present" | "absent" | "skip" | "clear";
}
interface TastingChanges {
  requestId: string;
  beverageId: string;
  baseRevision: number;
  axes: readonly AxisDecision[];
  character: readonly CharacterDecision[];
  dominantDescriptors?: readonly string[];
  resetDescriptorReview?: boolean;
  bitternessQuality?: BitternessQuality | null;
  bodyTexture?: BodyTexture | null;
  yeastBalance?: YeastBalance | null;
  yeastTags?: readonly YeastTag[];
  acknowledge: readonly string[];
  privateNote?: string | null;
}
type TastingSubmission = TastingChanges &
  (
    | {
        mode: "initial" | "retaste" | "edit" | "legacy_adoption";
        assignmentId: string;
        fillId: string;
        deckFingerprint: string;
      }
    | { mode: "edit" | "legacy_adoption"; assignmentId: null; fillId: null; deckFingerprint: null }
  );
```

The route supplies the tap ID if present. Resolve all other authority from the server. An omitted field leaves its previous answer and date intact. Explicit null clears a nullable micro-tag or note. Explicit empty dominant descriptor selection is a reviewed empty set. Reject conflicting reset plus explicit selection. Each answer must reference a valid axis/card or an allowed controlled picker ID. Reject duplicates and illegal combinations. Do not trust client snapshots, anchor sources, computed deltas, timestamps or batch IDs.

### Fingerprints and safe saves

Compute separate evidence and deck fingerprints. The evidence hash describes the normalized recipe snapshot and model/catalog versions without style or owner state. Never use the full source or evidence hash as a save concurrency condition. Hash a canonical, sorted whitelist of the effective cards, anchor stops and sources, open signal/acknowledgement IDs, candidate IDs, model, catalog and overlay versions. Exclude sync timestamps, live serving temperature, keg telemetry, MQTT readings, volatile diagnostics, formatting and source-array order. Capture contextual readings in the snapshot only as clearly attributed facts. Assignment identity and baseRevision are separate concurrency checks.

1. Authenticate, verify exact Origin and session CSRF, validate bounded JSON once. Reuse existing Admin HTTP helpers. Use private, non-cacheable responses.
2. Use a request UUID and canonical payload hash including route target. Inside a synchronous transaction replay the identical already-committed request before checking staleness. A reused ID with different contents returns 409.
3. Verify the active context if supplied. Check the beverage's latest revision against baseRevision. Recompute current pure evidence and applicable deck from local snapshots. Reject changed tasting-relevant fingerprint with 409 and offer reload/review. Never transfer a draft silently to a different beer.
4. Construct the pre-confirmation snapshot from **pure** evidence, with anchors/sources, RBR, loading, roast, candidate IDs, attention and relevant versions. Exclude credentials, raw notes and large source objects. Validate bounded snapshot payloads before insert.
5. Merge only deliberate changes. Record the whole effective owner state with field-level timestamps. Insert per-axis session rows only for submitted observations or explicit skips. No inferred agreement for untouched axes. Clear/acknowledgement alone cannot manufacture measurements.
6. A single-axis PATCH confirming an engine-supported axis records the **current** pre-edit engine prediction and `manual_override`, even if it equals the chosen value. Style, loading reference and no-anchor selections retain their real sources. Detached beverage-only custom observations remain outside batch comparisons.
7. Insert revision, axis rows and applicable assignment disposition atomically. No awaits in the SQLite transaction. On success publish existing dirty-ID live updates for every affected assignment after commit. Never broadcast sensory payloads or Admin notes over SSE. No notification on rollback or duplicate replay.

### HTTP surface

| Method and route                             | Contract                                                            |
| -------------------------------------------- | ------------------------------------------------------------------- |
| GET /admin/taps/:id/tasting                  | Eta guided session shell with usable form fallback                  |
| GET /api/admin/taps/:id/tasting              | TastingCardDeck including prior confirmations                       |
| GET /api/admin/taps/:id/tasting/attention    | AttentionReport                                                     |
| POST /api/admin/taps/:id/tasting/preview     | Validate draft, build same policy-redacted Story profile, no writes |
| POST /api/admin/taps/:id/tasting             | Initial tasting or re-taste                                         |
| PATCH /api/admin/taps/:id/tasting            | Partial edit or explicit clear                                      |
| PATCH /api/admin/beverages/:id/tasting       | Detached edit or legacy adoption with all-null context              |
| POST /api/admin/taps/:id/tasting/disposition | Later or keep_prior for the current assignment                      |
| GET /api/admin/beverages/:id/tastings        | Paginated revision history, newest first                            |
| GET /api/admin/tasting/calibration           | Local aggregated statistics, comparable counts and exclusions       |
| Existing public Story route                  | Replacement flavorProfile in PR 7                                   |

Use 201 for new guided revision, 200 for identical replay/partial edit, 401/403 existing auth guards, 404 missing resources, 409 stale state/reassigned tap/request conflict, 422 invalid choices and existing body-limit responses. Return revision ID, revision number, effective updated profile and remaining attention on success. Cap private notes at 500 Unicode characters. Escape everything at the rendering boundary.

## 8. PR 6 — guided tasting and manual parity

### Deterministic deck

Order: Bitterness, Body, Finish, Hop Aroma, Roast, Tartness, expressive yeast, unresolved adjuncts, rapid dominant flavors, preview. Always offer the three core axes. For each card show the current automatic estimate if applicable, recipe cues, a separate style benchmark if available, and an outline at the real anchor. Body, Finish and Tartness say **No recipe prediction**. The style may give a calibration example, never a saved answer. On re-tastes mark previous confirmations as muted rings.

| Card             | Trigger                                                                      | Anchor in priority order            |
| ---------------- | ---------------------------------------------------------------------------- | ----------------------------------- |
| Bitterness       | Always                                                                       | RBR, BU:GU, coarse IBU, style, none |
| Body and Finish  | Always                                                                       | Style, none                         |
| Hop Aroma        | Positive loading, aromatic hop addition, relevant overlay or previous answer | Loading reference, style, none      |
| Roast            | Positive evidence, relevant overlay or previous answer                       | Recipe, style, none                 |
| Tartness         | Souring evidence, style cue or previous answer                               | Style, none                         |
| Expressive yeast | Identified expressive strain, relevant overlay or previous answer            | Categorical selection               |
| Adjunct          | Each unresolved perceptibility signal                                        | Binary                              |
| Dominant flavor  | Prior choice, eligible recipe or style suggestion                            | Binary                              |

Show up to three rapid adjunct questions. List remaining unresolved signals in preview and retain them in attention. Rank flavors by prior selections, then recipe salience, then overlay suggestions. Deduplicate semantic aliases, break ties by stable ID. Exclude previously rejected suggestions from the rapid deck but offer them in Edit Tags. Aim for four to six rapid cards, maximum six, never pad with invented choices. Maximum three published chips. Detailed Brewfather data enables evidenced cards. Stats-only entries get core and relevant style coaching. A minimal unmatched beer gets three unanchored pill selections plus optional tags and preview.

### Interactions

- Top: axis name, anchor source, obvious distinction between recipe and style, compact cues and progress. Middle: swipe area, live stamp preview, button equivalents. Bottom: always-visible absolute pills, optional quality/texture/tags, Undo. No preselected answers.
- Use Pointer Events. Establish intent after 12 CSS px and a 1.2 dominant-to-perpendicular ratio. Horizontal commit at 22% card width for one step and 45% for two. Vertical commit at 22% height. Below threshold or pointercancel returns to rest. Do not interfere with scrolling outside the gesture area.
- Left reduces one or two, right increases one or two. **Disable**, never clamp, any out-of-range displacement. At 0 no left, at 4 no right. At 1 a deep left is unavailable, at 3 a deep right is unavailable. Show the actual proposed stop before release. Up accepts a real anchor. Down skips, preserves any prior answer and leaves an unanswered axis hidden. Without an anchor disable Left/Right/Up. A pill always chooses an exact stop.
- Binary flavor/adjunct: left Not there, right Taste it, down skip, no up. Yeast: left Spicy/Phenolic, up Balanced, right Fruity/Estery. Optional multi-tags Clove, Peppery, Banana, Bubblegum, Funk, Clean. Use a controlled searchable chip grid and private free text. A rejection suppresses the character claim but preserves factual ingredients/loading.
- Quality when heavy dry hopped: Soft/juicy, Crisp/biting, Green/hop burn. Body texture: Crisp, Smooth, Creamy, Syrupy. Allow micro-tag edits in preview after auto-advance.
- Keyboard: Left/Right ±1, Shift+Left/Right ±2, Up/Space accept anchor, Down skip, Z undo, Enter focused action. Do not hijack input, filter or note typing. Keep visible buttons, 44 px targets, focus management, screen reader announcements, reduced motion and usable no-JS manual forms.
- Choices advance the draft only. Undo restores the entire previous draft state. Warn on unsaved exit. The last card uses the real public projection for preview. Confirm Save explicitly. Regular tap edit must reuse these pills, options and validation for single-axis edits. Beverage-level Admin editing works without a current tap. Retain legacy adoption entry points. No network request per swipe.

## 9. PR 7 — public Story cutover

Replace the existing Story JSON fields `sensory` and `flavor` outright with `flavorProfile: PublicTapProfileV5 | null`. This is a breaking change. Document it and update consumers together. Remove the default eight-axis radar, required radar availability and old numeric bars from the Story path. Do not fabricate a legacy projection. Dashboard tiles remain untouched.

```ts
type RecipeSource = {
  source: "recipe";
  basis:
    "ibu" | "bugu" | "rbr" | "hop_schedule" | "roasted_grain" | "ingredient" | "recorded_process";
  inputQuality?: "measured" | "estimated" | "mixed";
};
type OwnerSource = { source: "brewer"; confirmedOn: string };
type PublicProvenance = RecipeSource | OwnerSource;
interface PublicBand<P extends PublicProvenance = PublicProvenance> {
  stop: Stop;
  label: string;
  provenance: P;
}
interface PublicCharacter {
  label: string;
  family: CharacterFamily;
  expression: "potential" | "confirmed" | "recorded";
  provenance: PublicProvenance;
}
interface PublicTapProfileV5 {
  version: "recipe-flavor-5";
  core: {
    bitterness: PublicBand | null;
    body: PublicBand<OwnerSource> | null;
    finish: PublicBand<OwnerSource> | null;
  };
  properties: {
    hopLoading: PublicBand<RecipeSource> | null;
    hopAroma: PublicBand<OwnerSource> | null;
    roast: PublicBand | null;
    tartness: PublicBand<OwnerSource> | null;
    bitternessQuality: string | null;
    bodyTexture: string | null;
  };
  character: readonly PublicCharacter[];
  processTags: readonly string[];
}
```

- One consolidated profile with five horizontal segments per band, accessible semantic labels and the source beside each property. Show “Estimated from recipe” or “Brewer-confirmed · [date]”. Retain original dates across partial edits. Respect the existing privacy-safe public date rules. Do not publish numerical confidence or internal floats.
- Display **Bitterness potential** before confirmation, **Bitterness** after. Display **Hop loading** for recipe evidence, **Hop aroma** for actual confirmation. A loading fact may remain separate from a perception when appropriate. Show a confirmed zero as its meaningful label. Leave unknowns null and hidden. Omit unavailable summaries. ABV remains a direct statistic.
- Use the brewer's observation before an estimate. Body, Finish, actual Hop Aroma, yeast expression and tartness intensity require the owner. Otherwise show only potential ingredient character with appropriate labeling. Recorded barrel contact indicates process, never intensity. No style interpolation, warmth prose, automatic malt rating or implication that a lower bound establishes dryness.
- When descriptorReview is unreviewed, select at most three public-eligible, unrejected recipe words by salience with deterministic ID tie-break and semantic deduplication. Once confirmed, publish **only** the owner's ordered selection, zero to three chips. No automatic filler in leftover slots. Confirmed yeast flavor tags count toward that limit. Explicit reset re-enables recipe suggestions. Skipping preserves prior state. Keep owner free text and all unconfirmed style cues private.
- Apply Mystery visibility before constructing any public response, including preview, HTML, JSON, targeted refreshes and accessible SVG/ARIA. Hidden sensory means a null profile. Process history requires recipe or description disclosure as well. Do not expose ingredient identity, source paths, provider URLs, private dates with household zone data, attention reasons, overlay cues, source metrics, fingerprints, notes or internal IDs. Reuse the existing server-side projection and disclosure enforcement. Keep SSE restricted to dirty identifiers.

## 10. PR 5 analytics queries and PR 8 reporting

Record signed delta as confirmed stop minus original anchor stop. Positive means the engine underestimated, negative means it overestimated. Zero is agreement even for an explicit manual selection. Nonzero counts as correction. Absolute gap ≥2 is a major miss. Track method independently. No auto-tuning.

Only genuine engine anchors (Bitterness and Roast) count in prediction statistics. Hop loading versus aroma is a separate proxy comparison. Body, Finish, Tartness and any other style-only anchor belong to style agreement only. No-anchor observations measure coverage. Do not turn a skipped, inherited, cleared, unreviewed or adopted value into a match. Report conditioning separately. These statistics describe owner corrections after seeing anchors. They cannot establish blind panel validity.

### First comparable observation

Run the following from a feature repository. Rank **before** filtering for dates or versions. The explicit beverage prefix exclusion is required even when other context checks are present. A genuine upstream batch can be comparable without a local fill. A custom fill is comparable only with a genuine fill context.

```sql
WITH comparable AS (
  SELECT r.id, r.batch_id, r.engine_version, r.tasted_at,
         a.axis, a.resolution_method, a.step_delta,
         ROW_NUMBER() OVER (
           PARTITION BY r.batch_id, a.axis
           ORDER BY r.tasted_at, r.revision, r.id
         ) AS observation_number
  FROM beverage_tasting_revisions r
  JOIN beverage_tasting_axis_results a ON a.tasting_id = r.id
  WHERE a.anchor_source = 'engine'
    AND a.confirmed_index IS NOT NULL AND a.anchor_index IS NOT NULL
    AND r.session_kind <> 'legacy_adoption'
    AND r.batch_id NOT LIKE 'beverage:%'
    AND (r.batch_id LIKE 'brewfather:%' OR
      (r.fill_id IS NOT NULL AND r.batch_id = 'fill:' || r.fill_id))
)
SELECT engine_version, axis, COUNT(*) AS comparable_batches,
       SUM(step_delta = 0) AS agreements,
       SUM(step_delta <> 0) AS corrections,
       SUM(ABS(step_delta) >= 2) AS major_misses,
       ROUND(100.0 * AVG(step_delta <> 0),1) AS override_rate_pct,
       ROUND(AVG(step_delta),2) AS signed_bias_steps,
       ROUND(AVG(ABS(step_delta)),2) AS mean_absolute_steps
FROM comparable
WHERE observation_number = 1
GROUP BY engine_version, axis
ORDER BY engine_version, axis;
```

### Input method and direction

```sql
WITH ranked AS (
  SELECT r.engine_version, a.axis, a.resolution_method, a.step_delta,
         ROW_NUMBER() OVER (
           PARTITION BY r.batch_id, a.axis ORDER BY r.tasted_at, r.revision, r.id
         ) AS n
  FROM beverage_tasting_revisions r
  JOIN beverage_tasting_axis_results a ON a.tasting_id = r.id
  WHERE a.anchor_source = 'engine'
    AND a.confirmed_index IS NOT NULL AND a.anchor_index IS NOT NULL
    AND r.session_kind <> 'legacy_adoption'
    AND r.batch_id NOT LIKE 'beverage:%'
    AND (r.batch_id LIKE 'brewfather:%' OR
      (r.fill_id IS NOT NULL AND r.batch_id = 'fill:' || r.fill_id))
)
SELECT engine_version, axis, resolution_method, COUNT(*) AS observations,
       SUM(step_delta > 0) AS underestimated,
       SUM(step_delta < 0) AS overestimated,
       SUM(step_delta = 0) AS matched,
       SUM(ABS(step_delta) >= 2) AS major_misses,
       ROUND(AVG(step_delta),2) AS mean_delta
FROM ranked
WHERE n = 1
GROUP BY engine_version, axis, resolution_method;
```

### Conditioning within the same physical fill

```sql
WITH observations AS (
  SELECT r.batch_id, r.fill_id, r.tasted_at, a.axis, a.confirmed_index,
         LAG(a.confirmed_index) OVER (
           PARTITION BY r.batch_id, r.fill_id, a.axis
           ORDER BY r.tasted_at, r.revision, r.id
         ) AS previous_index
  FROM beverage_tasting_revisions r
  JOIN beverage_tasting_axis_results a ON a.tasting_id = r.id
  WHERE a.confirmed_index IS NOT NULL
    AND r.session_kind IN ('initial','retaste')
    AND r.fill_id IS NOT NULL
    AND r.batch_id NOT LIKE 'beverage:%'
    AND (r.batch_id LIKE 'brewfather:%' OR r.batch_id = 'fill:' || r.fill_id)
)
SELECT axis, COUNT(*) AS repeat_observations,
       SUM(confirmed_index <> previous_index) AS changed,
       ROUND(AVG(confirmed_index - previous_index),2) AS mean_change_steps
FROM observations
WHERE previous_index IS NOT NULL
GROUP BY axis;
```

Show counts of unique batches, comparable observations, abstentions, unreviewed axes, matches, corrections, major misses, directional bias, method mix and within-fill changes. Keep style agreement and loading comparisons separately labeled. Below ten comparable batches show counts and “Collecting observations”. At 10–15 show preliminary directional trends with sample sizes. No cloud analytics. Exclude simulation history from real reports.

## 11. Verification and release checklist

### By PR

1. Run `node test/flavor-integrity.test.ts`, the existing model, property, normalization, catalog, corpus, refresh and Story tests. Exercise raw Brewfather exports through sanitizer and persisted-envelope reader. Compare before/after scores, bands, diagnostics, sources, coverage, descriptors and concentrations across all 107 cases. Preserve each finding in the PR body.
2. Verify v2 reads, v3 round-trips and truthful units. Remove style data entirely and compare recipe evidence. Change owner values without changing the unmodified estimate. Test every threshold just below, exactly at and just above boundaries. Test FG below 1, zero IBU, missing quantities and invalid attenuation. Numeric references: OG 1.065, FG 1.012 and IBU 50 yield GU 65, BU:GU ≈0.76923, ADF ≈0.81538, RBR ≈0.80760 and High. A 100 g dry hop in 20 L gives E 5, H ≈3.16060 and High. Black roast at 8% gives 3.64 and Strong.
3. Regenerate twice and compare bytes. Test alias collisions, guide mismatches, missing references, null vitals, RBR bounds, coverage gaps, Category 33 and missing artifact behavior. Assert that public code and payloads contain no coach imports or unconfirmed style candidates.
4. Test a fresh DB and a genuine upgraded v1 DB with tapped and detached beverages, manual zero values, multiple fills, mixed ownership and simulated state. Check reference schema equality, backup/restore, failed upgrade rollback, immutable rows and FK deletion behavior. Explicitly accept detached edits/adoption with null fingerprint, reject every partially null context and reject initial/re-taste with no tap.
5. Exercise authenticated API routes, wrong Origin, invalid CSRF, oversize bodies, malformed stops, stale assignment, concurrent edits, replay, changed input under same UUID and forced rollback. Assert no side effects on failure. Verify volatile readings and provider timestamps do not change deck fingerprints. Verify changed anchors, signals and candidate IDs do. Test a manual match, deep miss, skip, later re-taste, legacy adoption, sibling fill and detached custom edit in reporting SQL.
6. Test mobile Pointer Events, deep swipes, endpoint locks, unanchored cards, keyboard-only navigation, focus, undo, skip, tag picker, scroll, pointercancel, reduced motion and no-JS forms. Exercise 320 px through desktop. Ensure preview matches saved public projection. Cover normal and quick edit, multiple active taps, moving a keg, shared later fills, keep-prior and partial retaste dates.
7. Test SSR, JSON, accessible labels, SSE refresh and every Mystery sensory/process disclosure combination. Confirm one consolidated profile, no numeric confidence, no synthetic body/finish, reviewed-empty chips, single confirmed chip with no filler and reset. Verify old properties are gone and dashboard tiles untouched. Update the breaking API documentation.
8. Verify all real and simulated paths, backup/restore and production container smoke checks. Refresh docs, corpus reporting and PR evidence. Add v5 coverage by balance method, loading and roast bands, unknown and bound counts, style match rates, attention counts, candidate counts and deck sizes. Replace incompatible v4 behavior assertions with explicit v5 abstention tests at cutover.

### Reusable scenarios

| Scenario                            | Public acceptance                                                                                      | Admin acceptance                                       |
| ----------------------------------- | ------------------------------------------------------------------------------------------------------ | ------------------------------------------------------ |
| Equal-stats West Coast and Hazy IPA | With identical inputs except style, identical automatic flavor. Distinct schedules may change loading. | Different coaching. >6 g/L dry hop raises quality cue. |
| Dry Irish and Milk Stout            | Equal roast where weighted shares match. No predicted Finish.                                          | Lactose and gravity context, no lower-bound dryness.   |
| Hefeweizen without yeast            | No invented banana/clove.                                                                              | Optional 10A benchmark and manual confirmation.        |
| Minimal American IPA                | Coarse IBU potential only if valid, no inferred Body.                                                  | Style anchors if recognized, pill-only otherwise.      |
| Fruited sour                        | Potential only for quantified fruit. No automatic tartness.                                            | Souring prompt and unknown-dose review when relevant.  |
| Wood-aged strong stout              | Recorded contact subject to privacy. ABV alone cannot assert warmth.                                   | 33A/B questions without generic numeric drift.         |

### Standard checks

Use the repository's pinned Node 24 environment and locked dependencies. Run the following from the checkout. Write trial reports outside the checkout until reviewed.

```sh
npm ci
node --test test/flavor-*.test.ts test/story-*.test.ts
node scripts/report-flavor-corpus.ts /tmp/flavor-corpus-after.json
git diff --check
npm run check
npm run test:e2e
```

Run browser tests for the UI phases and release. Use the configured Chromium path where available. The full check requires loopback listeners and subprocess support. A sandbox EPERM is an environment failure to diagnose and rerun with the necessary permissions.

To compare descriptor changes, run this against each checkout and diff by case ID. The ordinary report intentionally does not record these labels.

```sh
node --input-type=module <<'JS'
import { corpus, evaluateFixture } from "./test/fixtures/flavor/corpus.ts";
for (const group of ["batches", "recipes"]) {
  for (const { caseId, input } of corpus[group]) {
    const result = evaluateFixture(input, group === "batches" ? "batch" : "recipe");
    console.log(caseId, JSON.stringify(result.calculation.descriptors.map(d => [d.role, d.label])));
  }
}
JS
```

For each handoff, record the base and topic commit, tests actually executed, remaining failures, fixture deltas, migration/rollback impact, new decisions and next PR. Never describe passing behavioral tests as measured sensory accuracy.
