# Recipe-informed flavor guidance

The [flavor-v5 implementation guide](flavor-v5-implementation.md) contains the stop thresholds and answer rules. Admin and Story use the same local recipe calculation. Brewfather aroma scores are ignored, including when selecting words guests see.

Tapboard computes deterministic guidance from local normalized brewing inputs. This is a transparent heuristic, not measured tasting data, a trained model, or a claim that recipes predict an individual drinker's perception. The offline 107-recipe corpus checks normalization, coverage, regression behavior, and counterfactuals; it is neither training data nor tasting ground truth.

The beer tasting form shows six bars in every guidance mode, in order from Bitterness, Body and Finish to Hop aroma, Roast and Tartness. Each bar has five stops from 0 through 4. Other beverages get Body, Finish and Tartness. The axis registry defines labels and order.

## Recipe estimates

The `recipeFlavor` calculation in `src/features/story/flavor/recipe-flavor.ts` takes the existing normalized recipe after scalar overrides. It shares ingredient resolution, dose weights, Body and Finish calculations with flavor-v4. It ignores style and tasting answers. Each axis has a five-stop estimate or null and a typed reason. The Admin presenter formats those facts in the operator's units.

Bitterness averages continuous IBU and gravity-adjusted balance positions before flooring. Without usable gravity it uses the IBU position alone. Hop aroma uses weighted grams per liter before saturation and Roast uses weighted grist percentage before the curve. Tartness stays null. The souring flag records evidence from a culture or finished-beer acid. Words above the existing salience floor rank together without role caps. Unknown-dose suggestions stay separate. See [the calculation rules](flavor-v5-implementation.md#4-pr-2-engine-flavor-v5).

## Inputs and source selection

Beverages owns normalization and persisted source snapshots; Story owns calculation and privacy projections. Snapshot payload schema version 2 contains `brewingInputs`. This payload version is independent of the source record's revision. A beverage without a recipe uses only its own type and numbers; it and an incomplete Custom ingredient schedule cannot establish absence.

Provider scalars use the first **valid** candidate, retaining zero, source path, units, provenance, and invalid-candidate diagnostics:

| Scalar           | Preferred candidates                                                                                |
| ---------------- | --------------------------------------------------------------------------------------------------- |
| OG               | measured batch OG, estimated batch OG, recipe OG                                                    |
| FG               | measured batch FG, estimated batch FG, recipe FG, recipe estimated FG                               |
| ABV              | measured batch ABV (provider-calculated), estimated batch ABV, recipe ABV                           |
| IBU / color      | estimated batch value, recipe value                                                                 |
| Fermenter volume | measured batch size, equipment fermenter volume, recipe batch size unless efficiency type is Kettle |

Operator scalar overrides take precedence by presence, including an explicit null that suppresses fallback. Missing, malformed, and zero are distinct. Transport validation is broader than the model's domain: model FG is 0.980–1.060, OG above 1 through 1.200, ABV 0–25%, IBU 0–200, and volume positive through 10,000 L. Bottling volume, a default density, water pH, mash pH, and carbonation targets do not stand in for these inputs.

Brewfather API-v2/export-v3 fermentables default to kg and hops to g. Misc and yeast amounts require explicit units. Mass conversion supports kg, g, mg, lb/lbs and oz; liquid and package amounts do not become mass. Custom inputs require explicit mass units and do not have a complete typed ingredient schedule. Collections are bounded to 100 rows; missing, rejected or truncated collections cannot prove absence. Complete empty arrays are distinct from missing arrays. Process step collections are bounded to 50 rows.

Hop uses normalize to boil, dry hop, whirlpool (including aroma/hopstand), first wort, mash, or unknown. Boil time is minutes only with a compatible unit. Dry-hop `day` is retained without assuming addition time; contact duration requires explicit days or the reviewed API-v2 convention. Export time without a unit is ambiguous. Day and contact duration never multiply dose. Unrecognized stages and concentrated hop forms remain limited or unavailable.

Reported batch attenuation and recipe attenuation remain separate from apparent attenuation recomputed as `100 × (OG − FG) / (OG − 1)`. Export recipe attenuation fractions are converted to percent; ambiguous fractional API values are diagnosed. Finish proxies validate each candidate and prefer applicable apparent, then reported, then recipe attenuation, without applying attenuation twice. Provider hop oil is retained without an oil-based score; bounded aroma categories can support descriptor labels without becoming magnitude coefficients.

The existing batch list (limit 50, `start_after`) and batch detail (`GET /v2/batches/:id`, no `include` filter) endpoints remain the only required reads. Detail supplies the embedded historical recipe, scalar candidates, typed ingredient arrays, process notes, mash/fermentation and water context. Hop aroma attributes (eight documented keys, 0–100), total oil, carbonation, and process steps are recognized but optional; absence is not a provider health failure. Tasting fields, readings/brew-tracker, inventory mirrors, images, account settings, arbitrary URLs and recursive prose extraction are excluded from the flavor pipeline. The recipe `teaser`, Brewfather's short drinker-facing text, is the linked source description; it is presentation text, never flavor evidence. No new write endpoint or permission is needed; the existing completion-policy workflow is unchanged. The local 100-call/hour budget, 1 MB response limit, backoff and cancellation remain stricter than the documented provider ceiling.

## Facts, coverage, and coefficients

The local catalog contains concise categorical producer facts, maker-sourced yeast, hop and malt entries generated from the labs', hop sources' and maltsters' own pages, reviewed aliases, identity guards, source URLs, and limitations. See [the catalog source ledger](flavor-catalog-sources.md). Names compare accent-folded, lowercase and without trademark signs. Strong manufacturer/laboratory plus product code matches precede exact aliases, the reviewed base-grain category fallback, and last-resort generic classes. The generic malt class uses name tokens (Victory/biscuit, honey malt, smoked, peated, acidulated, maltodextrin), then the Brewfather type and category with colour in °L (explicit `lovibond`, then an "NN L" product name, then SRM `color` converted): crystal below 3.5 °L is Carapils-like, below 75 °L light crystal and otherwise dark crystal; roasted at 100 °L or above is chocolate, dehusked or roasted by name; base malts map pilsner/pale/Vienna/Munich/aromatic by colour. Colour that conflicts with the category (roasted below 100 °L, base above 35 °L) stays unresolved with a diagnostic, as do extracts. Smoked and peated malts are their own families, acidulated (acid/sour) malt is pilsner-based, maltodextrin is a dextrin class with Carapils body, and an unlisted lactose keeps the lactose class. Custom Brewfather grains sometimes store °L in `color`; without an "NN L" name such a grain can land one colour band low, an ambiguity the data cannot resolve. Generic malt classes carry no words. A maltster's own product entry names the product and its words; its family, body and roast still come from the reviewed identity guards and the Brewfather category and colour above, so a maltster's page never decides how a malt is dosed. A Brewfather name that a maltster uses for a whole colour series (Bairds "Caramel/Crystal Malt", Briess "Caramel Malt") names the one product whose stated colour range holds the row's colour, rounded to whole numbers; a colour in no range names no product. A product match keeps any identity/colour conflict diagnostic from the classification. Name-token classes in `INGREDIENT_CLASSES` then cover other ingredients (never yeasts, whose character comes only from their maker): Brewfather Water Agent and Fining types; processing aids; and flavour adjuncts (spices, herbs, citrus, fruit, coffee, cocoa, coconut, nuts, vanilla, oak, spirits) for miscs and for fermentables typed Other, Adjunct or untyped. An unmatched hop name is retried without origin and conventional-form words; concentrated hop products stay unresolved with a reason. There is no runtime catalog lookup. Bare Hallertau (a region) stays unknown and proprietary blends do not acquire guessed constituents; original Briess Carapils, Carapils Copper and Weyermann products remain distinct. Producer descriptors are factual context, not producer endorsement of Tapboard's numeric coefficients.

The engine's coefficients are separately authored heuristics. Grist uses positive mass fractions where possible, otherwise complete percentages totaling 100 ± 0.5%. Processing aids and flavour adjuncts (fruit or spices entered as fermentables) are not grist; when they carry their own Brewfather percentage and the whole recipe totals 100 ± 0.5%, grist percentages are rescaled to the grist. Numeric composition support needs complete inputs, at least 85% classified fraction, and no unresolved product above 5% after combining its contributions. Supported absence needs complete contributor coverage. A grist mass/percentage disagreement above two percentage points is diagnosed. Extract ingredients totaling above 5% are unsupported for malt/roast and receive no extract-derived adjunct body bonus.

Resolve identities before checking thresholds. Within each role, combine equivalent fermentables and flavor adjuncts by normalized product, classification, form and preparation. Sum mass and percentage independently, retaining all source paths. A missing mass leaves the total incomplete. Apply cutoffs to the combined flavored sugar class, total acidulated malt and total extract. Count a yeast strain once for descriptor salience, while checking each original yeast entry for souring evidence. Hop exposure remains stage-specific. The collection limits and completeness checks apply to original input rows.

These intermediate curves interpolate linearly and clamp at their endpoints. See the guide for the final conversion to stops.

| Axis / component                    | Curve points or calculation                                                                        |
| ----------------------------------- | -------------------------------------------------------------------------------------------------- |
| Bitterness IBU base                 | (0,0), (10,0.8), (20,1.6), (35,2.5), (50,3.4), (70,4.2), (100,5)                                   |
| Sweetness FG                        | (0.990,0), (1.000,0.1), (1.004,0.4), (1.008,0.8), (1.012,1.4), (1.018,2.4), (1.026,3.6), (1.040,5) |
| Sweetness attenuation fallback      | (50,5), (60,4), (70,3), (78,2), (85,1), (92,0)                                                     |
| Lactose floor, g/L                  | (0,0), (5,0.2), (10,0.4), (20,0.8), (40,1.5)                                                       |
| Body FG                             | (0.990,0.3), (1.000,0.5), (1.006,0.9), (1.010,1.4), (1.014,2), (1.020,2.9), (1.028,3.8), (1.040,5) |
| Body attenuation fallback           | (50,5), (60,4), (70,2.5), (78,1.5), (85,0.75), (92,0)                                              |
| Adjunct body bonus weighted percent | (0,0), (5,0.15), (15,0.4), (30,0.75), (50,1)                                                       |

Roast weights are black 1, chocolate 0.8 and dehusked 0.35. Body weights are oats/flaked wheat/chit 1, rye 0.8, wheat 0.5 and Carapils 0.4.

Boil aroma weights interpolate (0 min,0.5), (5,0.25), (10,0.15), (20,0.06), (30,0.03), (60,0.02); first wort is 0.02, whirlpool 0.6, dry hop 1, mash 0. A 0–1 minute addition steeps like a short whirlpool, while a rolling boil strips hop volatiles within minutes. Complete dose/stage data and defensible volume are required; a resolved cultivar is not required for magnitude. Concentrated forms are unsupported and resolve to no identity. Unknown identities limit descriptors and remain in the denominator.

Sweetness subtracts 0.08 times the IBU base and uses lactose as a floor, not an additive double count. When lactose is the only finish evidence, the Finish stop stays unavailable and Admin shows the missing-gravity reason. A partial lactose dose can raise the floor using the known grams. Hop exposure, lactose and adjuncts all require a finite fermenter volume above zero and at most 10,000 L. FG is a residual-extract proxy, not sugar concentration. Body adds `clamp((ABV−3)×0.08, 0, 0.6)` and `adjunct bonus × (1−base/5)`; polymer composition is not measured. Barrel history never boosts alcohol.

## Process context and disclosure

The parser reads at most 30 authorized notes plus batch notes, with 4,000 characters and 40 clauses per text. Explicit completed barrel, wood, spirit or vanilla-extract additions can produce bounded process categories. Negated, planned, uncertain and future clauses are excluded. Contradictory timing is marked inconsistent; no duration, dosage or sensory score is inferred. Raw notes, timestamps and narrative text are not persisted in process facts.

The latest public tasting applies across Filled Kegs. Tastings can be saved before the beverage is tapped. A skipped bar falls back to the current recipe. Before any public tasting, a legacy typed value wins over the recipe, including zero. A reviewed empty word list suppresses recipe words. The Story shows a single brick per visible value. Story and `flavorProfile.axes` omit Hop aroma at None or Subtle and omit Roast and Tartness at None. The legacy `sensory` and `flavor` fields retain their existing behavior. The summary uses the visible words and Body, Bitterness, positive Tartness and Finish when no description is present. Mystery can suppress the entire profile. Process tags additionally require recipe or description disclosure.

## Calibration

Admin Calibration counts one eligible submitted answer per beer and bar across Filled Kegs in every guidance mode. It compares the answer with the current estimate and the estimate stored at tasting. With predictions on, the form saves the shown stop even if a recipe sync changes it before save. Leaving an estimated bar alone counts as exact, including at None or Subtle. With predictions off, the form carries no recipe stops and the server stores the current estimate for each answered bar at save time. Untouched bars without shown estimates are skipped. Calibration shows a blind breakdown and recipe-showing counts for left as is and taps at the same, higher or lower stops. Each comparison has its own denominator and shows an exact-agreement percentage from ten beers. A later kept answer can corroborate an earlier green tasting when the surviving history supports that connection.

Admin tasting can independently show engine predictions and BJCP-style guidance. A private selection or an exact match for the effective style name selects one entry from the local table. Style ranges and sensory prompts only inform the operator during tasting. The comparison omits the beer’s IBU when predictions are off. The public projection receives the existing tasting values and explicitly picked words.

## Persistence, refresh, and verification

Migration 2 leaves typed data intact. Migration 3 adds private guidance defaults, a private style selection, and evidence for answers guided by a style with predictions off. Tastings sort by time and then insertion sequence. Only the latest can be edited. An edit retains the date, keg and unchanged answer evidence. Deleting a tasting restores the preceding projection. Recipe sync changes fallback values without rewriting history.

The full offline fixture corpus stays in test/report tooling. It is never imported into a normal volume, sent to a browser, written to logs, or fetched from a private account for this workflow. Simulation alone uses seven minimized anonymized history snapshots: five on-tap beers (Oktoberfest (fixture B064), Saison (fixture B058), Porter (fixture B061), IPA (fixture B033), Bourbon Barrel Stout (fixture B026)) and two On Deck (Hefeweizen (fixture B052), Spiced Lager (fixture B060)). Their labels are truthful style/fixture identifiers because original names are unavailable. Selected historical scalars, normalized ingredients, and process facts supply recipe guidance without fabricated sensory overrides. The internal offline attachment stores payload-schema-2 snapshots as immutable detached Custom sources in the synthetic `offline-history` namespace, with no real account, external link, HTTP route, or additional schema migration. Historical fermentation volume and simulated keg volume remain separate. Regenerate the machine-readable corpus report with Node 24:

```sh
node scripts/report-flavor-corpus.ts
# Optional explicit output path:
node scripts/report-flavor-corpus.ts /tmp/flavor-corpus.json
```

The report preserves the historical flavor-v4 corpus including fingerprints in test tooling. The same run prints flavor-v5 stop counts and changed words. Neither report uses tasting history.
