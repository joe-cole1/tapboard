# Tapboard flavor-v5 and guided tasting

This is the approved implementation guide, revision 5. [Flavor model](flavor-model.md) describes the running code. Where the code and this guide disagree about what exists today, trust the code.

Revision 5 adds independent tasting guidance switches, private BJCP style selection, and calibration across all submitted tasting modes. The flavor-v5 closeout gives every beer the same six tasting bars.

Revision 4 keeps revision 3's design and answers an outside review. For PR 2 it changes only section 4: the Body row, the bitterness fallback, two fields on the words and the reason sentences. For PR 3 it changes how answers are worked out and stored, and adds "None of these" and "More bars".

The swipe deck, its server-built cards, fingerprints, re-taste prompts and generated BJCP dataset of revision 2 are gone. Do not bring them back from git history.

## 1. Start here

1. **Read [`AGENTS.md`](../AGENTS.md) first.** Its rules apply to every coding agent, and some agents don't load it by themselves.
2. **Look at the design before any UI work** (section 2).
3. Find the next open row below, and check merged PRs to confirm it.

| PR  | Deliverable                                                                                  | State         |
| --- | -------------------------------------------------------------------------------------------- | ------------- |
| 1   | Evidence integrity in the flavor-v4 engine                                                   | Merged (#307) |
| 2   | Engine flavor-v5: five-stop estimates, reasons and ranked words. Nothing public changes yet  | Merged (#308) |
| 3   | Tastings: storage, the form, the phone tag button and the public Story, **shipped together** | Merged (#309) |
| 4   | Calibration report                                                                           | Merged (#310) |
| 5   | Style notes, tasting guidance defaults and calibration across all modes                      | Merged (#311) |
| 6   | Six-bar beer form and flavor-v5 review fixes                                                 | Merged (#312) |

flavor-v5 is complete.

PR 3 ships as one piece so that nobody saves a tasting that guests can't see. If it is too large to review, the migration and repository may go first, because nothing reads them yet.

Update this table in each PR.

### What the operator decided

- Guests see one result per property. Before the first tasting, one line says it is estimated from the recipe. After it, nothing says where a value came from or whether it differs from the recipe.
- A value is a **point**, not an amount: each bar highlights exactly one of five bricks, in Admin and for guests. Bars never fill up to the value.
- **What you see is what gets saved.** With predictions on, an untouched bar with an estimate means "I agree with the recipe". Saving straight away agrees with every shown estimate.
- "None of these" says that none of the flavor words fit.
- The recipe's pick and its reason are available when **Show engine predictions** is on. With it off, an untouched bar is **skipped**, and the form starts empty even when tasting again.
- Anyone in Admin can taste. Tastings don't record who.
- The latest tasting is what guests see. Every tasting is kept with its date, for the later work in section 10.
- The style never changes what guests see. It only helps the person tasting.
- The calibration report stays. Out-of-style notes stay as one plain line, with no badge and nothing to dismiss.

## 2. The design

**The approved design is the claude.ai artifact [Tapboard tasting form](https://claude.ai/artifact/Sjn4ovz3fRkCK2BiDrGxzw).** It is private to the operator, so an agent usually can't open it. The same design is in this repository:

| File in [`docs/design/tasting-form/`](design/tasting-form/)      | Shows                                                 |
| ---------------------------------------------------------------- | ----------------------------------------------------- |
| [`index.html`](design/tasting-form/index.html)                   | **The working form.** Open it in a browser and use it |
| [`1-tag-page.png`](design/tasting-form/1-tag-page.png)           | The page a phone tag opens, with "Taste this beer"    |
| [`2-first-tasting.png`](design/tasting-form/2-first-tasting.png) | First tasting: the lighter brick is the recipe's      |
| [`3-tasting-again.png`](design/tasting-form/3-tasting-again.png) | Tasting again: last answers filled in, reasons folded |
| [`4-saved.png`](design/tasting-form/4-saved.png)                 | After saving, with what guests see                    |
| [`5-dark.png`](design/tasting-form/5-dark.png)                   | Part-way, in Admin's dark colors                      |
| [`6-computer.png`](design/tasting-form/6-computer.png)           | Part-way on a computer                                |
| [`7-recipe-hidden.png`](design/tasting-form/7-recipe-hidden.png) | A historical hidden-prediction state                  |

`2-first-tasting.png`, `3-tasting-again.png`, `5-dark.png`, `6-computer.png`, `7-recipe-hidden.png` and the working form in `index.html` predate the tasting setup screen and the six-bar form. Don't rebuild the **Hide the recipe until I answer** switch or the **More bars** fold that they show.

The comment at the top of `index.html` lists the addresses of its other states, such as `?start=again&reasons=folded` and `?beer=Porter`. It loads the app's own stylesheets from `public/css/`.

How to use it:

- **Match it** for layout, order, wording, spacing and states. Compare your own screenshots at 390 px and 1280 px, light and dark, with these files before asking for review.
- **This guide wins on behavior and numbers.** The beers in the design are made up. Every sentence and value on a real page comes from the engine.
- **Don't copy its code.** The reference uses inline styles, which the app's Content-Security-Policy blocks, and a small client-side renderer. Build the form in Preact with classes in `public/css/`, using tokens and existing components (`page-header`, `form`, `switch`, `button`, `disclosure`, `notice`, `card`, `tag-actions`). The new parts are the step bar and the word chip. One stylesheet block draws the step bar for both the form and the Story.
- On the Story, the bars use the current display theme's tokens. `4-saved.png` shows them in Admin's colors.
- If something must differ from the design, or needs a screen it doesn't show, ask the operator. Sections 5 and 6 list what it leaves out, such as changing a saved tasting.

## 3. Scale and vocabulary

A stop is 0 to 4. Keep one registry of axes and labels, and use it everywhere.

| Axis       | 0          | 1      | 2        | 3           | 4         |
| ---------- | ---------- | ------ | -------- | ----------- | --------- |
| Bitterness | Very low   | Low    | Moderate | High        | Assertive |
| Body       | Very light | Light  | Medium   | Medium-full | Full      |
| Finish     | Bone dry   | Dry    | Balanced | Off-dry     | Sweet     |
| Hop aroma  | None       | Subtle | Moderate | Pronounced  | Saturated |
| Roast      | None       | Hint   | Moderate | Strong      | Intense   |
| Tartness   | None       | Crisp  | Moderate | Tart        | Puckering |

Malt and alcohol warmth are no longer rated. ABV stays on the Story as a number.

**On the tasting form**, every beer shows all six bars in the order above, in every guidance mode. Other drinks show Body, Finish and Tartness, without recipe estimates.

**On the Story and in `flavorProfile.axes`**, guests see the bars with values in the same order. Hop aroma is omitted at None and Subtle. Roast and Tartness are omitted at None. This applies to recipe estimates, typed values and tasting values.

## 4. PR 2: engine flavor-v5

The engine stays pure: no database, network, clock, style or tasting input. Changing only a beer's style must not change its output. Reuse the flavor-v4 resolution, coverage rules, curves and hop and roast weights as merged in PR 1. This PR adds the flavor-v5 result beside flavor-v4; PR 3 switches the callers and deletes the parts of flavor-v4 that nothing uses.

```ts
type Stop = 0 | 1 | 2 | 3 | 4;
type TastingAxis = "bitterness" | "body" | "finish" | "hopAroma" | "roast" | "tartness";

interface RecipeEstimate {
  /** null: the recipe can't say. Never a guessed middle, and never zero for "missing". */
  readonly stop: Stop | null;
  /** The facts used, for the sentence and nothing else. The presenter writes the words. */
  readonly reason: EstimateReason;
}
interface RecipeFlavor {
  readonly modelVersion: "recipe-flavor-5";
  readonly catalogVersion: string;
  readonly axes: Readonly<Record<TastingAxis, RecipeEstimate>>;
  /** Strongest first. `role` is the strongest contributor's; only the old public JSON needs it. */
  readonly words: readonly {
    readonly word: string;
    readonly role: BrewingIngredientRole;
    readonly ingredients: readonly string[];
  }[];
  /** From ingredients whose dose is unknown and not already in `words`. For the form only. */
  readonly unknownDoseWords: readonly string[];
  readonly souring: boolean;
}
```

`EstimateReason` is a discriminated union with one member per case in "Reasons" below. Keep the existing diagnostics and catalog gaps for the "Why these estimates?" section.

### Estimates

Each stop starts at the listed boundary. Compare unrounded values with a 1e-9 tolerance.

| Axis       | Compared value                                                                          | Stops 1, 2, 3, 4 start at |
| ---------- | --------------------------------------------------------------------------------------- | ------------------------- |
| Bitterness | The mean of two positions, below                                                        | 1, 2, 3, 4                |
| Body       | flavor-v4 body value, below                                                             | 1.0, 1.6, 2.3, 3.3        |
| Finish     | flavor-v4 sweetness value (FG curve or attenuation, less 0.08 × the flavor-v4 IBU base) | 0.3, 1.0, 1.9, 2.8        |
| Hop aroma  | Weighted hop dose E in g/L: Σ(grams × stage weight) ÷ liters, before saturation         | 0.25, 1.5, 4, 12          |
| Roast      | Weighted roasted grain: 100 × Σ(fraction × class weight), before the flavor-v4 curve    | 0.5, 2, 5, 10             |
| Tartness   | Never estimated. `souring` informs the private explanation                              | —                         |

**Bitterness** combines how much bitterness there is with how much the beer balances. IBU alone calls a 65 IBU imperial stout Assertive. Balance alone calls a 25 IBU saison High.

1. GU = 1000 × (OG − 1). With GU ≥ 10, BU:GU = IBU ÷ GU.
2. ADF = (OG − FG) ÷ (OG − 1). With 0 ≤ ADF ≤ 1.5, balance = BU:GU × (1 + ADF − 0.7655), the [relative bitterness ratio](https://docs.brewfather.app/recipes/designer/relative-bitterness-ratio). Without a usable ADF, balance = BU:GU.
3. Turn IBU into a position with boundaries 10, 20, 40, 65, and balance into one with 0.25, 0.45, 0.70, 1.00. A position is the stop plus how far the value is toward the next boundary. The first stop starts at 0. Above the last boundary, use the width of the stop before it and stop at 4.99.
4. The estimate is the mean of the two positions, rounded down after adding the 1e-9 tolerance. Without a usable balance (no OG, or GU below 10), use the IBU position alone. Without an IBU, the stop is null.

**Body** is flavor-v4's whole formula, unchanged: the FG curve (or the attenuation curve without an FG), plus 0.08 for each point of ABV above 3% up to 0.6, plus the adjunct bonus × (1 − curve value ÷ 5). A missing ABV adds nothing. Keep the ABV part: without it, 36 of the 107 corpus beers land on another stop.

**Lactose** keeps its flavor-v4 floor: it can raise Finish, but never sets it alone. **Hop aroma** is null when a dose, stage or the batch volume is unusable, or for unsupported concentrates. **Roast** is null when the grain bill is incomplete. Domain limits stay as in flavor-v4: OG above 1 to 1.200, FG 0.980–1.060, IBU 0–200, liters above 0 to 10,000. An operator's gravity, IBU or ABV override still wins, including a cleared one.

These boundaries are provisional rules of thumb, chosen so the corpus lands in sensible places. They are not measurements. The calibration report exists to improve them.

Reference results for tests:

| Input                                                | Expected                                            |
| ---------------------------------------------------- | --------------------------------------------------- |
| 48 IBU, OG 1.088, FG 1.014                           | Positions 3.320 and 2.546, mean 2.933, **Moderate** |
| 36 IBU, OG 1.060, FG 1.015                           | Positions 2.800 and 2.563, mean 2.681, **Moderate** |
| 50 IBU, OG 1.065, FG 1.012                           | Balance 0.8076, positions 3.400 and 3.359, **High** |
| B026, imperial stout, 65 IBU                         | **High**                                            |
| R042, saison, 25.2 IBU, OG 1.033                     | **Moderate**                                        |
| FG 1.014, 5% ABV, 15% oats                           | Body 2.4, **Medium-full**                           |
| FG 1.014, no ABV, 15% oats                           | Body 2.24, **Medium**                               |
| 30 IBU, OG 1.005                                     | IBU position alone, 2.5, **Moderate**               |
| FG 1.014 with 48 IBU                                 | Finish 1.471, **Balanced**                          |
| 6 oz of dry hops and 2 oz in the whirlpool, 5 US gal | E 10.8, **Pronounced**                              |
| 6% chocolate malt and 3% black malt                  | Weighted 7.8%, **Strong**                           |

Corpus counts for stops 0 to 4 using unrounded positions: Bitterness 4, 26, 48, 18, 11. Body 2, 22, 52, 25, 6. Finish 7, 45, 36, 17, 2. Hop aroma 39, 39, 9, 14, 6. Roast 86, 11, 0, 8, 2. Explain any difference in the PR.

### Words

Use the flavor-v4 word salience and floor, but rank all words together: no limit per ingredient role. The first **three** are the recipe's words for guests. The form tints up to **five**. An ingredient with an unknown dose adds no ranked word. Its words go in `unknownDoseWords`: the form offers them untinted after the others, and guests never see them unless someone picks one.

For each word, sum each named ingredient's weighted contributions before saturation. List contributors strongest first in `ingredients`. Keep the strongest and any others supplying at least 20% of that word. The `role` remains the largest contributing role. Keep flavor-v4 evidence references in their original order.

The unknown-dose rule includes honey, maple and molasses or treacle. Omit explicit zero doses and remove any suggestion already in the ranked words.

Words come only from ingredient makers' text or from an ingredient that names its flavor. A style word never becomes a recipe word.

### Reasons

Every estimate explains itself in one short sentence that uses only what the calculation used. Write them in a presenter beside `src/features/web/admin/flavor-notes.ts`, with the operator's units. Say "stopped at" for a measured or operator-entered FG and "should stop at" for a target or estimate.

| Axis                       | Sentence                                                                                                                                                                                                                                          |
| -------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Bitterness                 | "Moderate: 48 IBU is middling for a beer this strong (1.088)." See the two choices below. Without a usable balance: "Moderate: 48 IBU. The strength isn't known." At 0 IBU: "Very low: 0 IBU."                                                    |
| Body                       | "Medium-full: it stopped at 1.014, oats are 15% of the grain, and 9.7% alcohol adds a little." Name the largest body grain from 5% up, and the alcohol only if it moved the stop                                                                  |
| Finish                     | "Balanced: 1.014 leaves a little sweetness, and the hops offset it." Use the Finish stop before hops for the sweetness phrase (below). Mention hops only if they moved the stop or took off 0.2 or more, and lactose only if it raised the value. |
| Body, Finish without an FG | "Balanced: 82% attenuation. The final gravity isn't known." At 86%: "Dry: 86% attenuation. The final gravity isn't known." Add the same endings as above                                                                                          |
| Hop aroma                  | "Pronounced: 6 oz of dry hops in 5 gal, and 2 oz in the whirlpool." Show the two largest contributions. At None use the full schedule (below).                                                                                                    |
| Roast                      | "Strong: 6% Chocolate Malt and 3% Black Malt." Combine the recipe's own grain names, largest actual share first, to one decimal as for Body. At None use "None: no roasted malt." or "None: only 0.3% Black Malt."                                |
| Tartness                   | "Soured with [ingredient]. The recipe can't say how tart it is." Otherwise omit the first sentence. Ignore zero-dose acids. Secondary, bottling, packaging and finished-beer additions count as finished beer.                                    |
| Words                      | "Citra: citrus and tropical fruit." Take the strongest ingredient of each of the first three words in order, without repeats. For each, list all the first five words crediting it, in rank order.                                                |
| No value                   | "The recipe can't say:" and what is missing, such as "no final gravity". For extract above 5% use "The recipe can't say: too much malt extract to judge the grain."                                                                               |

Finish uses "very little sweetness" at stop 0, "a little sweetness" at 1 or 2, "some sweetness" at 3 and "a lot of sweetness" at 4. With attenuation alone and an effective hop offset, end with "and the hops offset some sweetness."

For Hop aroma at None, say "None: no hops." for an empty schedule. Say "None: the hops boiled too long to leave much aroma." only when all positive additions were boiled for more than zero minutes, first wort or mash. If any were at flameout, in the whirlpool or dry hopped, list the amounts instead.

Bitterness makes two choices:

- **How much**, from the balance stop: 0 or 1 "not much", 2 "middling", 3 or 4 "a lot".
- **For what beer**, from the OG: below 1.045 "for a beer this light (1.038)", 1.045 to 1.064 "for a 1.052 beer", from 1.065 "for a beer this strong (1.088)".

## 5. PR 3: tastings

New feature folder `src/features/tasting/`: `service.ts`, `repository.ts`, `tasting-validation.ts`, `types.ts`. Story gets the latest tasting through a reader passed in `src/application.ts`. Neither service imports the other's runtime code.

### What a tasting holds

A tasting belongs to a **beverage**, so it covers every Tap and later Keg of that beer. It also remembers which Filled Keg it was tasted from, if any.

Each saved bar records its stop, what the recipe said at that moment, and how the answer came about:

| `answer` | Meaning                                                       |
| -------- | ------------------------------------------------------------- |
| `blind`  | The person chose a brick with both kinds of guidance off      |
| `tapped` | The person chose a brick with either kind of guidance showing |
| `left`   | Untouched with the recipe showing: agreement                  |
| `kept`   | Already selected when the form opened, and not changed        |
| no row   | Skipped: the person didn't answer it                          |

Each bar carries its own `blind`, rather than the tasting carrying one flag. So a bar changed later, with the recipe in view, can't pass as a blind answer.

Never show guests these differences. They exist because an untouched form would otherwise make the engine look right every time.

### Migration 2

**The operator approved migration 2, `beverage-tastings`, exactly as shown. Changes need new approval.** Check the current ledger first, append the version, and leave version 1 alone.

```sql
CREATE TABLE beverage_tastings (
  id TEXT PRIMARY KEY CHECK (length(CAST(id AS BLOB)) = 36),
  beverage_id TEXT NOT NULL REFERENCES beverages(id) ON DELETE CASCADE,
  fill_id TEXT REFERENCES fills(id) ON DELETE SET NULL,
  tasted_at TEXT NOT NULL,
  still_green INTEGER NOT NULL CHECK (still_green IN (0, 1)),
  note TEXT CHECK (note IS NULL OR length(CAST(note AS BLOB)) BETWEEN 1 AND 2000),
  words_answer TEXT CHECK (words_answer IN ('blind', 'tapped', 'left', 'kept')),
  updated_at TEXT NOT NULL
);
CREATE INDEX idx_beverage_tastings_latest ON beverage_tastings (beverage_id, tasted_at);
CREATE INDEX idx_beverage_tastings_fill ON beverage_tastings (fill_id);

CREATE TABLE beverage_tasting_axes (
  tasting_id TEXT NOT NULL REFERENCES beverage_tastings(id) ON DELETE CASCADE,
  axis TEXT NOT NULL
    CHECK (axis IN ('bitterness', 'body', 'finish', 'hopAroma', 'roast', 'tartness')),
  stop INTEGER NOT NULL CHECK (stop BETWEEN 0 AND 4),
  answer TEXT NOT NULL CHECK (answer IN ('blind', 'tapped', 'left', 'kept')),
  recipe_stop INTEGER CHECK (recipe_stop IS NULL OR recipe_stop BETWEEN 0 AND 4),
  PRIMARY KEY (tasting_id, axis),
  CHECK (answer <> 'left' OR (recipe_stop IS NOT NULL AND stop = recipe_stop))
);

CREATE TABLE beverage_tasting_words (
  tasting_id TEXT NOT NULL REFERENCES beverage_tastings(id) ON DELETE CASCADE,
  position INTEGER NOT NULL CHECK (position BETWEEN 1 AND 3),
  word TEXT NOT NULL CHECK (length(CAST(word AS BLOB)) BETWEEN 1 AND 64),
  PRIMARY KEY (tasting_id, position),
  UNIQUE (tasting_id, word)
);
```

`words_answer` is null when the words were skipped. "None of these" is an answer with no word rows.

"Latest" is `ORDER BY tasted_at DESC, rowid DESC`, and "earliest" is the reverse. IDs are random, so they can't break a tie.

**Typed values from today's Sensory tab.** Don't convert or backfill them. `beverage_sensory_overrides` becomes read-only. Until a beverage's first tasting, its typed values, which are 0 to 10, still win over the recipe, at `round(value × 4 ÷ 10)`: hops become Hop aroma and sweetness becomes Finish. Typed malt and alcohol are no longer shown. The first tasting replaces all of them, and its form opens with them selected (below). The eight number fields leave the Add beverage form, the Sensory tab and the Admin JSON input.

### The form

| Method and route                                       | Does                                                                                                                                                                     |
| ------------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| GET `/admin/beverages/:id/taste`                       | The setup screen, or the form with `?start=1`. The `recipe` and `style` switches select guidance. `?tap=2` names the Tap and `?tasting=<id>` changes the latest tasting. |
| POST `/admin/beverages/:id/tastings`                   | Saves a new tasting, then redirects to its saved page                                                                                                                    |
| GET `/admin/beverages/:id/tastings/:tastingId`         | The saved page: what guests see                                                                                                                                          |
| POST `/admin/beverages/:id/tastings/:tastingId`        | Changes that tasting in place and keeps its date                                                                                                                         |
| POST `/admin/beverages/:id/tastings/:tastingId/delete` | Deletes it                                                                                                                                                               |

Use the existing Admin helpers for sign-in, CSRF, limits, notices and errors. There is no JSON API: nothing needs one.

**What is selected when the form opens**

| Form                            | Selected                                                                                   |
| ------------------------------- | ------------------------------------------------------------------------------------------ |
| First tasting                   | Nothing, except bars with a typed value, which start on that value                         |
| Tasting again                   | Every bar and word of the latest tasting, whatever its `answer` was. Bars it skipped: none |
| Predictions off, first or again | Nothing                                                                                    |
| Changing a saved tasting        | See "Changing a saved tasting"                                                             |

"Still tastes green" and the note start empty in every new tasting.

**Working out the answers.** Each bar is a radio group. For a new tasting the server decides, for each bar:

1. A brick was posted: `blind` with both kinds of guidance off, `kept` if that brick was selected when the form opened, otherwise `tapped`. An answer given with BJCP guidance alone carries that evidence separately.
2. With predictions on, an untouched bar with a shown estimate is `left` at the shown stop, including None and Subtle.
3. An untouched bar with no shown estimate is skipped.

With predictions on, `recipe_stop` is the stop shown when the form opened, or null if the recipe had no estimate. A recipe sync between opening and saving does not replace the shown stop. If validation brings the form back, it says when a change makes the current explanation inapplicable. The form also posts the recipe's top three words as shown.

With predictions off, the form contains no `shown_*` fields, including after a validation error. At save time the server fills `recipe_stop` for each answered bar from the current recipe estimate, or null if none is available. It ignores any posted `shown_*` values.

**Clear** takes the selection off and returns to the recipe's value.

**Nothing answered** means no bar and no `words_answer` to save. A note or "still green" alone doesn't count. Keep what was typed and say "Nothing to save yet. Answer at least one." For a beer with predictions off, also offer to start over with predictions on.

**Changing a saved tasting.** "Change this tasting" on the saved page edits the same tasting; it isn't a new one. Its date and keg stay. The form opens with engine predictions showing and says "Only what you change is updated." Then, for each bar:

- Saved as `blind`, `tapped` or `kept`: its brick is selected. Saved as `left`: untouched, or selected if today's recipe says something else, so that the form still shows what was saved.
- Not changed: its row stays exactly as it was, `answer` and `recipe_stop` included. A skipped bar stays skipped; show it as "Not answered" beside the recipe's value.
- Another brick chosen: `tapped`, with the shown stop.
- Cleared: `left` at the shown stop, or no row if the recipe has no value.

Words follow the same four rules as one set. Only the latest tasting can be changed. If another save makes an edit stale, show the submitted draft for reference and leave history intact. Toggling style guidance while editing keeps the draft. A new tasting can keep a prefilled answer only while the tasting it came from is still current and unchanged, or while the beverage still has no tasting if the form used legacy values.

**Which keg.** With `?tap=`, the tasting belongs to the keg on that Tap, if it holds this beverage. Without it, or if it doesn't, use the keg that is on a Tap with this beverage when there is exactly one, otherwise none. The form posts that Filled Keg, so a swap before saving doesn't change it.

**Flavor words** are checkboxes, three at most, numbered as they are tapped. Order: the recipe's words, then the style's, then the unknown-dose ones; a different list while the recipe is hidden (below). "More words" opens the full list of catalog words (148 today), alphabetical, with a filter box when JavaScript is on. Only catalog words can be saved. Work out the set as one answer:

1. Words posted: `blind`, `kept` (the same words in the same order as when the form opened) or `tapped`, as for a bar.
2. **"None of these"** posted, the last chip before "More words": the same three answers, with no word rows. Picking it clears the words, and picking a word clears it. Without JavaScript, both together is an error that keeps every answer.
3. Nothing posted: `left` with the shown top three, or skipped if the recipe was hidden or has no words.

Checkboxes post in page order, so a hidden field holds the order. It starts with the order already saved, and JavaScript updates it. Words it doesn't name come after, in page order.

**Show engine predictions** and **Show BJCP style** start from **Admin → System → Tasting defaults**. Both are independent, and a new workspace starts with predictions on and style guidance off. **Start tasting** loads the selected mode by GET. **Start over** returns to setup. Saving a private style returns to setup with the loaded switch choices, or the current choices when JavaScript is on. A beer with no prior match uses the style default when it gains a match.

With predictions off, the server omits recipe estimates, reasons and word cues. The words are a **fixed list of 21 common ones**, the same for every beer, in alphabetical order, then **None of these** and **More words**. The list stays fixed and plain even with BJCP guidance on.

**Reasons** are open on a computer. On a phone they are open for the first three tastings ever saved, then folded behind "Why the recipe says moderate". Render them open and let JavaScript fold them.

**"Still tastes green, or burns the throat"** appears when the recipe puts Hop aroma at Pronounced or more, and for every beer while the recipe is hidden. Like the note, it is never shown to guests.

**Without JavaScript** the form must still save. "More words" uses native `<details>`. A radio below each bar can clear the choice. Newly picked words rank in the order listed, and choosing more than three gives an error that keeps every answer.

**Double taps.** The form carries the new tasting's ID, made when the page is drawn. Posting an ID that already exists for that beverage leads to its saved page and changes nothing.

**Accessibility.** Each bar is a `fieldset` with a legend and native radios, so arrow keys work. Every brick is at least 44 px high to tap and names its stop to screen readers, and the recipe's brick adds "(recipe)". Color is never the only signal: the recipe has a dot, the choice has its name beside the title. Focus is visible, and nothing scrolls sideways at 320 px.

### Where it is offered

- **Phone tag page (`/t/:number`).** "Taste this beer", with "Not tasted yet", is the first action while the keg on that Tap has not been tasted, unless something is due: an unfinished scale check, line cleaning, or a keg at 10% or less. Then it comes last. Once tasted, it moves to the small buttons as "Taste it again". Say "Taste this" for drinks that aren't beer. Keep the page's other labels.
- **"Has been tasted"** means that a tasting names that Filled Keg, or that a tasting of the beverage without a keg was saved after this one went on the Tap.
- **The Beverage page.** The Sensory tab becomes **Flavor**, at `/flavor`. It shows the current values, "Taste this beer", past tastings with their dates and kegs, and the existing "Why these estimates?" section. Each past tasting can be deleted, and the latest can be changed.
- **The Tap's page** links to the form.
- **The Taps list** shows the muted words "Not tasted yet" once a keg has been on for seven days without a tasting. If the beverage has any other tasting, say "Last tasted on an earlier keg". This is worked out when the page is drawn: no table, no job, no notification, and nothing under "Needs attention".

The saved page previews the selected Tap's public profile, including its Mystery settings. If there is no single Tap to preview or the public profile is hidden or empty, the page labels the full profile for Admin and explains what guests can see.

### What guests see

For each bar: the latest tasting's value, else the typed value before any tasting, else the recipe's estimate. A bar that was skipped keeps the recipe's estimate. The visibility rules in section 3 apply after choosing the value, including for tasted Hop aroma at Subtle. Words follow the same order as one set. "None of these" is a value: guests then see no words, not the recipe's.

- Before any tasting, if a recipe estimate is shown, one line reads "Estimated from the recipe." After a tasting, no line, label or tooltip mentions the recipe, the date or a difference.
- The radar chart, the old number bars, "Expected character" and "How this is estimated" go. The generated summary sentence stays where it is today, only when there is no description, without alcohol warmth: "Citrus and pine character with a medium-full body, moderate bitterness and a dry finish." It uses the words, Body, Bitterness, Tartness above None, and Finish, from the values guests see, in lower case. Leave out what has no value, and leave out the sentence when it would hold neither a word nor two bars. Recorded process tags stay.
- Dashboard cards don't change.
- Mystery's flavor setting hides the whole profile and the summary sentence, in HTML, JSON and accessible text, before the response is built. Process tags also need the recipe or description to be revealed, as today: otherwise `processTags` is empty in both `flavorProfile` and `flavor`.
- After a save, change or delete commits, send the existing live update for every Tap pouring that beverage. It carries IDs only.

**Public JSON** is an external contract, so add to it and keep the old shape:

```ts
interface PublicFlavorProfile {
  readonly estimated: boolean;
  readonly axes: readonly {
    readonly key: TastingAxis;
    readonly label: string;
    readonly stop: Stop;
    readonly value: string;
  }[];
  readonly words: readonly string[];
  readonly processTags: readonly string[];
}
```

Add it as `flavorProfile`, null when hidden. Keep `sensory` and `flavor` and fill them from the same values:

- A value is stop × 1.25, with hops from Hop aroma and sweetness from Finish. Use every known value, also for a bar that guests don't see: None is 0. Only a bar without a value is unavailable. Malt and alcohol become unavailable, which clients already handle.
- `descriptors` are the words. Before a tasting, each has its recipe `role`. After one, every word has `miscs`, because a picked word has no ingredient.
- `incomplete` is true only before a tasting, when one of the five estimable beer bars has no estimate. The engine never estimates Tartness.
- `source` is `manual` for every value once a beer is tasted, so the JSON doesn't reveal which bars were skipped.

### The rest of the PR

- **Simulation:** taste some sample beers and leave some untasted, give one two tastings, and replace the cider's typed values with a tasting. Include one "None of these", a style-only answer that appears in Calibration, and a private style choice. Keep one beer with typed values only and leave the stout on Tap 7 unmatched.
- **Activity:** entries for a saved, changed and deleted tasting. Never include the note.
- **Deleting:** count tastings in a beverage's deletion impact. The setting that deletes a beverage with its last Filled Keg removes its tastings too, so warn about this on the Filled Keg deletion confirmation.
- **Docs:** README, architecture, operations, development and flavor-model.
- **Design system:** name the new step bar and word chip in the PR and offer to add them.

## 6. PR 4: calibration report

One Admin page, linked from the Beverages list, that answers: how close are the recipe estimates to what we taste? **The design doesn't include it.** Build it from existing table and card components, and show the operator a screenshot before asking for review.

- **Every submitted tasting mode counts.** Compare each eligible beer and bar with **today's engine** and the stored `recipe_stop` from when tasted. Submitting an untouched shown recipe prediction records an exact match against the stored prediction. Opening the form changes neither comparison. Each column has its own denominator and shows missing estimates.
- The blind breakdown shows answers given with both switches off. With predictions on, the response counts are left as is, tapped the same, tapped higher and tapped lower. These counts include estimates at None and Subtle. Style-only answers are identified in All tasting modes. The evidence list marks a difference between estimates or a recipe saved since the tasting date.
- One beverage counts once per bar. Leave out tastings marked still green, then take the earliest `blind`, `tapped` or `left` answer. If there is none, but a later `kept` answer repeats one from a green tasting, count that one as the answer it repeats. Never count a `kept` answer that repeats a typed value.
- Leave out a beverage from each comparison for which it has no estimate. A stored estimate alone can still support the historical comparison.
- Cover Bitterness, Body, Finish, Hop aroma and Roast. For each: the same, one step off, two or more off, and whether the engine guesses too low or too high.
- Show exact-agreement percentages from ten beers for each comparison. Include the number still needed below ten.
- Nothing adjusts the engine automatically. The simulation workspace keeps its own database, so it never mixes with real tastings.

## 7. PR 5: style notes

Tapboard uses the BJCP 2021 Beer Style Guidelines with permission. Guest party pages include the style reference, copyright credit and link to the current guidelines. A judging session credits the guidelines of its format: 2021 Beer, 2026 Mead or 2025 Cider. See the [BJCP reuse rules](https://www.bjcp.org/faq/i-want-to-use-your-style-guidelines-can-i/).

The current beer edition is [2021](https://www.bjcp.org/bjcp-style-guidelines/). Many recipes carry 2015 tags because Brewfather writes them.

**The data** is a hand-written table, `src/features/tasting/styles.ts`: about 23 styles, no build step, download or dependency. Each entry has the 2021 code and name, aliases, the OG, FG, IBU, color and ABV ranges, a **first and last stop** for each relevant axis, up to five catalog words, and one short sentence per axis. Write the sentences in our own words. Copy the numbers from the style's page on bjcp.org and have the operator review the table.

Start with what the corpus contains: 1D American Wheat Beer, 2A International Pale Lager, 4A Munich Helles, 4B Festbier, 4C Helles Bock, 5B Kölsch, 6A Märzen, 7A Vienna Lager, 7B Altbier, 10A Weissbier, 12A British Golden Ale, 15A Irish Red Ale, 17C Wee Heavy, 18A Blonde Ale, 18B American Pale Ale, 19A American Amber Ale, 20A American Porter, 20C Imperial Stout, 21A American IPA, 21C Hazy IPA, 24A Witbier, 25B Saison and 26D Belgian Dark Strong Ale.

**Matching** tries the private Admin choice first, then the beverage's effective style name. Tapboard already saves the Brewfather recipe's style name. Fold case, accents and punctuation and match a complete name or alias. “New England IPA” and “Hazy IPA (New England / NEIPA)” resolve to 21C, and “American-Style Maerzen/Oktoberfest” resolves to 6A. Codes and recipe titles supply no automatic match. Seasonal styles have no entry. Offer a private selection on the linked batch’s Presentation tab, the custom beverage’s Info tab and the tasting setup. The brewer can choose Saison for a specialty beer when the base style fits.

**On the form**, when **Show BJCP style** is on and a beer matches:

- The style's name and code, with "Change style" linking to where the style is edited: Info for a custom beverage, Presentation for a Brewfather one. The link is there without a match too, as "Set the style" when there is none. It can ship in PR 3.
- A thin line under each bar from the style's first to last stop, and a Style sentence under the Recipe one.
- When engine predictions are also on, show recipe words, style words and unknown-dose words in that order, without duplicates. Underline style words. They reach guests only if someone picks them.
- One plain line when ABV, IBU or color is outside the range, at the precision shown: "Stronger than usual for the style (6–9%)." When predictions are on and all three measures are known and in range, say "Strength, bitterness and color are all usual for the style." With predictions off, omit the bitterness comparison entirely. When strength and color are both known and in range, say "Strength and color are usual for the style."

The server leaves out the style guidance and comparison line when style is off or there is no match. When both switches are off, it also leaves out the style name and batch metrics. Range text names the endpoints so readers can use it without interpreting the line under the bricks.

## 8. Checks

Run `npm run check` for every PR, and `npm run test:e2e` for PRs 3 to 6. PR 3 changes a migration and transactions, so `AGENTS.md` also asks for a code review and a security review.

**PR 2**

- The reference results above, and each boundary just below, at and just above.
- A value a hair below a boundary, within the tolerance, on the Bitterness mean too. OG 1.005 uses the IBU alone. Body with and without an ABV.
- An ingredient with an unknown dose is in `unknownDoseWords` and not in `words`.
- Each reason sentence, including None, no FG, and the three strengths of beer.
- The same output for any style, and for one hop addition split into two.
- Missing OG, FG, IBU, volume and grain give null, never 0. A real 0 IBU gives Very low.
- `node scripts/report-flavor-corpus.ts <file outside the checkout>`: report the counts and every change in words.
- flavor-v4 results, the Story and its JSON are unchanged.

**PR 3**

- A fresh database and an upgraded version 1 database, with typed values including 0, several Filled Kegs of one beer, a detached recipe and the simulation workspace. Backup and restore still work.
- Every row of the answer rules: tapped on the recipe's brick, left alone including None and Subtle, kept, cleared, skipped, blind, predictions off and untouched, and no recipe. Then the same for tasting again, for typed values, and for tasting again with the recipe hidden.
- Changing a saved tasting: only the note, one bar, a cleared bar, a skipped bar and the words. Unchanged rows, the date and the keg stay the same, also after a sync changed the recipe. An older tasting is refused.
- Words: tapped order, an unchanged order without JavaScript, "None of these" alone and with a word, and guests seeing no words after it.
- A note or "still green" alone, with the recipe hidden, is refused and keeps what was typed.
- The keg: from its Tap, from the Beverage page, with the beer on two Taps, and with it on none. Both Taps update live.
- Two tastings in the same millisecond have one clear order. Drinks that aren't beer get their three bars and "Taste this".
- A sync between opening and saving saves what was shown. A double post makes one tasting. A bad stop, an unknown word, a fourth word, or a Filled Keg of another beverage is rejected.
- Deleting the latest tasting brings back the one before, then typed values, then the recipe.
- Guests: the estimate line before tasting and nothing after. Every Mystery combination in HTML, JSON and accessible text. The note, "still green", answers and dates never leave Admin.
- The old `sensory` and `flavor` JSON keep their shape: None is 0, no value is unavailable, and a picked word has a role.
- With both switches off and JavaScript off, different beers get the same bars and words. Recipe guidance stays absent after an answer.
- Browser: exactly one brick on for each bar, keyboard only, JavaScript off, 320 px to desktop, light and dark, and every display theme on the Story.

**Calibration:** each exclusion and group, a green tasting followed by a kept answer, the ten-beer limit, and a changed engine moving the current comparison while the saved comparison stays fixed. Verify that opening a form contributes no evidence and that submitting its engine predictions counts as exact against the saved estimates.

**PR 5:** every alias, no partial matches, old tags, no match, all four guidance defaults, saved private style choices, displayed range boundaries, and proof that style guidance stays out of public responses.

## 9. Not part of this

Combining or averaging tastings, naming tasters, guests' own flavor votes, automatic tuning, reminders that notify, swipe gestures, mash temperature or titratable acidity models, and downloading style data. Ask the operator before adding any of them.

## 10. Tasting parties

Start a party for one Filled Keg from the Beverage’s **Flavor** tab. The host sees a link, QR code and response count. Beer defaults to hidden engine predictions and a visible name. With predictions shown, guests may also see public style, ABV and IBU. The host can hide the name and details entirely. Mystery requires that choice and allows predictions only when Flavor is revealed. The choices are fixed at start. Other drinks have three bars and no predictions setting. For beer with predictions and a matching public style, the host can enable BJCP reference bands on the form and comparison.

Guests use the same tasting bars and vocabulary as Admin, in one phone-first form that works without JavaScript. An untouched bar is skipped, even with predictions shown. Each browser can edit its answer while voting is open. The random party cookie discourages repeat answers but cannot fully prevent them. Tapboard stores no guest IP addresses. If cookies are blocked, the page keeps the guest’s choices and asks them to allow cookies.

A party follows its Filled Keg between Taps. Taking the Fill off tap, changing what Mystery hides in conflict with the party, or reaching 24 hours ends voting. At least three explicit picks qualify a bar for the result. It uses the middle stop, with the host choosing if the two middle stops differ. A word needs at least two picks, and the result includes up to three. **None of these** overrides them if picked more often than every word.

Approval saves one tasting at the time voting ended. An existing newer tasting stays current in Story. A party result is blind for Calibration only when predictions were hidden, and **Still tastes green** excludes it. Approval and confirmed rejection keep totals and delete individual answers. After 30 days without a decision, accessing parties removes the expired individual answers and retains the totals. Deleting a Fill preserves its closed party with the Beverage. Deleting the Beverage removes its parties and their answers.

The saved-answer screen shows the guest’s choices. If the host enables immediate group results, it also shows qualifying medians after submission. This preview freezes while the host reviews the result. Once the host approves, submitted browsers can view the final comparison and spread for 30 days. A scoped browser receipt preserves the guest’s own choices while Tapboard deletes individual answers from its database. The host presentation shows the QR and response count during voting and the aggregate after approval. Both screens refresh automatically and offer a manual refresh link.

Migration 4 adds the party and answer tables. Migration 5 adds comparison and style settings plus the receipt signing key. See [architecture](architecture.md#tasting-parties) for the privacy and transaction boundaries.
