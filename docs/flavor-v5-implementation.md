# Tapboard flavor v5 and guided tasting

This is the approved implementation guide, revision 3. It describes the **target**; [Flavor model](flavor-model.md) describes today's code. Where the code and this guide disagree about what exists today, trust the code.

Revision 3 replaces revision 2. The swipe deck, its server-built cards, fingerprints, re-taste prompts and generated BJCP dataset are gone. Do not bring them back from git history.

## 1. Start here

1. **Read [`CLAUDE.md`](../CLAUDE.md) first.** Its rules apply to every coding agent, and some agents don't load it by themselves.
2. **Look at the design before any UI work** (section 2).
3. Find the next open row below, and check merged PRs to confirm it.

| PR  | Deliverable                                                                                  | State           |
| --- | -------------------------------------------------------------------------------------------- | --------------- |
| 1   | Evidence integrity in the v4 engine                                                          | Merged (#307)   |
| 2   | Engine v5: five-stop estimates, reasons and ranked words. Nothing public changes yet         | In progress     |
| 3   | Tastings: storage, the form, the phone tag button and the public Story, **shipped together** | After 2         |
| 4   | Calibration report                                                                           | After 3         |
| 5   | Style notes: the Style lines, the "usual for the style" range and the out-of-style line      | Waiting on BJCP |

PR 3 ships as one piece so that nobody saves a tasting that guests can't see. If it is too large to review, the migration and repository may go first, because nothing reads them yet.

PR 5 waits for the BJCP's permission (section 7). Until then the form works without anything that comes from a style.

Update this table in each PR.

### What the operator decided

- Guests see one result per property. Before the first tasting, one line says it is estimated from the recipe. After it, nothing says where a value came from or whether it differs from the recipe.
- A value is a **point**, not an amount: each bar highlights exactly one of five bricks, in Admin and for guests. Bars never fill up to the value.
- **What you see is what gets saved.** An untouched bar means "I agree with the recipe".
- The recipe's pick and its reason are always available on the form.
- A switch hides the recipe until each bar is answered. With it on, an untouched bar is **skipped**, because nobody can agree with something they haven't seen.
- Anyone in Admin can taste. Tastings don't record who.
- The latest tasting is what guests see. Every tasting is kept with its date, for the later work in section 10.
- The style never changes what guests see. It only helps the person tasting.
- The calibration report stays. Out-of-style notes stay as one plain line, with no badge and nothing to dismiss.

## 2. The design

**The approved design is the claude.ai artifact [Tapboard tasting form](https://claude.ai/artifact/Sjn4ovz3fRkCK2BiDrGxzw).** It is private to the operator, so an agent usually can't open it. The same design is in this repository:

| File in [`docs/design/tasting-form/`](design/tasting-form/)      | Shows                                                   |
| ---------------------------------------------------------------- | ------------------------------------------------------- |
| [`index.html`](design/tasting-form/index.html)                   | **The working form.** Open it in a browser and use it   |
| [`1-tag-page.png`](design/tasting-form/1-tag-page.png)           | The page a phone tag opens, with "Taste this beer"      |
| [`2-first-tasting.png`](design/tasting-form/2-first-tasting.png) | First tasting: the lighter brick is the recipe's        |
| [`3-tasting-again.png`](design/tasting-form/3-tasting-again.png) | Tasting again: last answers filled in, reasons folded   |
| [`4-saved.png`](design/tasting-form/4-saved.png)                 | After saving, with what guests see                      |
| [`5-dark.png`](design/tasting-form/5-dark.png)                   | Part-way, in Admin's dark colors                        |
| [`6-computer.png`](design/tasting-form/6-computer.png)           | Part-way, on a computer                                 |
| [`7-recipe-hidden.png`](design/tasting-form/7-recipe-hidden.png) | "Hide the recipe until I answer", with one bar answered |

The comment at the top of `index.html` lists the addresses of its other states, such as `?start=again&reasons=folded` and `?beer=Porter`. It loads the app's own stylesheets from `public/css/`.

How to use it:

- **Match it** for layout, order, wording, spacing and states. Compare your own screenshots at 390 px and 1280 px, light and dark, with these files before asking for review.
- **This guide wins on behavior and numbers.** The beers in the design are made up. Every sentence and value on a real page comes from the engine.
- **Don't copy its code.** The reference uses inline styles, which the app's Content-Security-Policy blocks, and a small client-side renderer. Build the form in Eta with classes in `public/css/`, using tokens and existing components (`page-header`, `form`, `switch`, `button`, `disclosure`, `notice`, `card`, `tag-actions`). The new parts are the step bar and the word chip. One stylesheet block draws the step bar for both the form and the Story.
- On the Story, the bars use the current display theme's tokens. `4-saved.png` shows them in Admin's colors.
- If something must differ from the design, or needs a screen it doesn't show, ask the operator. Sections 5 and 6 list what it leaves out.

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

**Which bars appear**, on the form and for guests, in the order above:

- **Beer:** Bitterness, Body and Finish always. Hop aroma unless the recipe puts it at None or Subtle. Roast unless the recipe puts it at None. Tartness when the recipe contains a recognized souring culture or a finished-beer acid, or when there is no recipe.
- **Anything else:** Body, Finish and Tartness, without recipe estimates.
- A bar with a saved or typed value always appears on the form.
- Guests see only bars that have a value, and not Hop aroma, Roast or Tartness at None.

"Unless" matters: a beer without a recipe can't rule anything out, so it gets every bar. On the 107-recipe corpus, 58 beers get three bars, 48 get four and one gets five.

## 4. PR 2: engine v5

The engine stays pure: no database, network, clock, style or tasting input. Changing only a beer's style must not change its output. Reuse the v4 resolution, coverage rules, curves and hop and roast weights as merged in PR 1. This PR adds the v5 result beside v4; PR 3 switches the callers and deletes the parts of v4 that nothing uses.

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
  /** Strongest first. */
  readonly words: readonly { readonly word: string; readonly ingredients: readonly string[] }[];
  readonly souring: boolean;
}
```

`EstimateReason` is a discriminated union with one member per case in "Reasons" below. Keep the existing diagnostics and catalog gaps for the "Why these estimates?" section.

### Estimates

Each stop starts at the listed boundary. Compare unrounded values with a 1e-9 tolerance.

| Axis       | Compared value                                                                  | Stops 1, 2, 3, 4 start at |
| ---------- | ------------------------------------------------------------------------------- | ------------------------- |
| Bitterness | The mean of two positions, below                                                | 1, 2, 3, 4                |
| Body       | v4 body value (FG curve, or attenuation without an FG, plus the adjunct bonus)  | 1.0, 1.6, 2.3, 3.3        |
| Finish     | v4 sweetness value (FG curve or attenuation, less 0.08 × the v4 IBU base)       | 0.3, 1.0, 1.9, 2.8        |
| Hop aroma  | Weighted hop dose E in g/L: Σ(grams × stage weight) ÷ liters, before saturation | 0.25, 1.5, 4, 12          |
| Roast      | Weighted roasted grain: 100 × Σ(fraction × class weight), before the v4 curve   | 0.5, 2, 5, 10             |
| Tartness   | Never estimated. `souring` only decides whether the bar appears                 | —                         |

**Bitterness** combines how much bitterness there is with how much the beer balances. IBU alone calls a 65 IBU imperial stout Assertive. Balance alone calls a 25 IBU saison High.

1. GU = 1000 × (OG − 1). With GU ≥ 10, BU:GU = IBU ÷ GU.
2. ADF = (OG − FG) ÷ (OG − 1). With 0 ≤ ADF ≤ 1.5, balance = BU:GU × (1 + ADF − 0.7655), the [relative bitterness ratio](https://docs.brewfather.app/recipes/designer/relative-bitterness-ratio). Without a usable ADF, balance = BU:GU.
3. Turn IBU into a position with boundaries 10, 20, 40, 65, and balance into one with 0.25, 0.45, 0.70, 1.00. A position is the stop plus how far the value is toward the next boundary. The first stop starts at 0. Above the last boundary, use the width of the stop before it and stop at 4.99.
4. The estimate is the mean of the two positions, rounded down. Without a usable OG, use the IBU position alone. Without an IBU, the stop is null.

**Lactose** keeps its v4 floor: it can raise Finish, but never sets it alone. **Hop aroma** is null when a dose, stage or the batch volume is unusable, or for unsupported concentrates. **Roast** is null when the grain bill is incomplete. Domain limits stay as in v4: OG above 1 to 1.200, FG 0.980–1.060, IBU 0–200, liters above 0 to 10,000. An operator's gravity, IBU or ABV override still wins, including a cleared one.

These boundaries are provisional rules of thumb, chosen so the corpus lands in sensible places. They are not measurements. The calibration report exists to improve them.

Reference results for tests:

| Input                                                | Expected                                            |
| ---------------------------------------------------- | --------------------------------------------------- |
| 48 IBU, OG 1.088, FG 1.014                           | Positions 3.320 and 2.546, mean 2.933, **Moderate** |
| 36 IBU, OG 1.060, FG 1.015                           | Positions 2.800 and 2.563, mean 2.681, **Moderate** |
| 50 IBU, OG 1.065, FG 1.012                           | Balance 0.8076, positions 3.400 and 3.359, **High** |
| B026, imperial stout, 65 IBU                         | **High**                                            |
| R042, saison, 25.2 IBU, OG 1.033                     | **Moderate**                                        |
| FG 1.014 with 15% oats                               | Body 2.4, **Medium-full**                           |
| FG 1.014 with 48 IBU                                 | Finish 1.471, **Balanced**                          |
| 6 oz of dry hops and 2 oz in the whirlpool, 5 US gal | E 10.8, **Pronounced**                              |
| 6% chocolate malt and 3% black malt                  | Weighted 7.8%, **Strong**                           |

Corpus counts for stops 0 to 4, from a prototype of these rules: Bitterness 4, 25, 49, 18, 11. Body 2, 22, 52, 25, 6. Finish 7, 45, 36, 17, 2. Hop aroma 39, 39, 9, 14, 6. Roast 86, 11, 0, 8, 2. Explain any difference in the PR.

### Words

Use the v4 word salience and floor, but rank all words together: no limit per ingredient role. The first **three** are the recipe's words for guests. The form tints up to **five**. An ingredient with an unknown dose adds no ranked word, but the form offers its words untinted after the others.

Words come only from ingredient makers' text or from an ingredient that names its flavor. A style word never becomes a recipe word.

### Reasons

Every estimate explains itself in one short sentence that uses only what the calculation used. Write them in a presenter beside `src/features/web/admin/flavor-notes.ts`, with the operator's units. Say "stopped at" for a measured FG and "should stop at" for a target or estimate.

| Axis       | Sentence                                                                                                                                                                                                            |
| ---------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Bitterness | "Moderate: 48 IBU is middling for a beer this strong (1.088)." The balance stop picks "not much", "middling" or "a lot". Say "this light" below 1.045. Without an OG: "Moderate: 48 IBU. The strength isn't known." |
| Body       | "Medium-full: it stopped at 1.014, and oats are 15% of the grain." Name the largest body grain from 5% up; otherwise stop after the gravity                                                                         |
| Finish     | "Balanced: 1.014 leaves a little sweetness, and the hops offset it." Mention hops only if they moved the stop or took off 0.2 or more, and lactose only if it raised the value                                      |
| Hop aroma  | "Pronounced: 6 oz of dry hops in 5 gal, and 2 oz at flameout." The two largest contributions                                                                                                                        |
| Roast      | "Strong: 6% chocolate malt and 3% black malt."                                                                                                                                                                      |
| Tartness   | "Soured with [ingredient]. The recipe can't say how tart it is."                                                                                                                                                    |
| Words      | "Citra gives citrus and tropical fruit." One sentence per ingredient, up to three                                                                                                                                   |
| No value   | "The recipe can't say:" and what is missing, such as "no final gravity"                                                                                                                                             |

## 5. PR 3: tastings

New feature folder `src/features/tasting/`: `service.ts`, `repository.ts`, `tasting-validation.ts`, `types.ts`. Story gets the latest tasting through a reader passed in `src/application.ts`. Neither service imports the other's runtime code.

### What a tasting holds

A tasting belongs to a **beverage**, so it covers every Tap and later Keg of that beer. It also remembers which Filled Keg it was tasted from, if any.

Each saved bar records its stop, what the recipe said at that moment, and how the answer came about:

| `answer` | Meaning                                               |
| -------- | ----------------------------------------------------- |
| `tapped` | The person chose a brick, even if it was the recipe's |
| `left`   | Untouched with the recipe showing: agreement          |
| `kept`   | The same value as in the last tasting                 |
| no row   | Skipped: nothing was shown and nothing was chosen     |

Never show guests these differences. They exist because an untouched form would otherwise make the engine look right every time.

### Migration 2

**The operator must approve this SQL before the PR is written; use plan mode.** Check the current ledger first, append the version, and leave version 1 alone.

```sql
CREATE TABLE beverage_tastings (
  id TEXT PRIMARY KEY CHECK (length(CAST(id AS BLOB)) = 36),
  beverage_id TEXT NOT NULL REFERENCES beverages(id) ON DELETE CASCADE,
  fill_id TEXT REFERENCES fills(id) ON DELETE SET NULL,
  tasted_at TEXT NOT NULL,
  recipe_hidden INTEGER NOT NULL CHECK (recipe_hidden IN (0, 1)),
  still_green INTEGER NOT NULL CHECK (still_green IN (0, 1)),
  note TEXT CHECK (note IS NULL OR length(CAST(note AS BLOB)) BETWEEN 1 AND 2000),
  words_answer TEXT CHECK (words_answer IN ('tapped', 'left', 'kept')),
  model_version TEXT NOT NULL CHECK (length(CAST(model_version AS BLOB)) BETWEEN 1 AND 64),
  updated_at TEXT NOT NULL
);
CREATE INDEX idx_beverage_tastings_latest ON beverage_tastings (beverage_id, tasted_at DESC, id);
CREATE INDEX idx_beverage_tastings_fill ON beverage_tastings (fill_id);

CREATE TABLE beverage_tasting_axes (
  tasting_id TEXT NOT NULL REFERENCES beverage_tastings(id) ON DELETE CASCADE,
  axis TEXT NOT NULL
    CHECK (axis IN ('bitterness', 'body', 'finish', 'hopAroma', 'roast', 'tartness')),
  stop INTEGER NOT NULL CHECK (stop BETWEEN 0 AND 4),
  answer TEXT NOT NULL CHECK (answer IN ('tapped', 'left', 'kept')),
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

`words_answer` is null when the words were skipped.

**Typed values from today's Sensory tab.** Don't convert or backfill them. `beverage_sensory_overrides` becomes read-only. Until a beverage's first tasting, its typed values still win over the recipe, at `round(value × 4 ÷ 10)`: hops become Hop aroma and sweetness becomes Finish. Typed malt and alcohol are no longer shown. The first tasting replaces all of them. The eight number fields leave the Add beverage form, the Sensory tab and the Admin JSON input.

### The form

| Method and route                                       | Does                                                                                              |
| ------------------------------------------------------ | ------------------------------------------------------------------------------------------------- |
| GET `/admin/beverages/:id/taste`                       | The form. `?tap=2` gives the breadcrumb and Back link; `?tasting=<id>` changes the latest tasting |
| POST `/admin/beverages/:id/tastings`                   | Saves a new tasting, then redirects to its saved page                                             |
| GET `/admin/beverages/:id/tastings/:tastingId`         | The saved page: what guests see                                                                   |
| POST `/admin/beverages/:id/tastings/:tastingId`        | Changes that tasting in place and keeps its date                                                  |
| POST `/admin/beverages/:id/tastings/:tastingId/delete` | Deletes it                                                                                        |

Use the existing Admin helpers for sign-in, CSRF, limits, notices and errors. There is no JSON API: nothing needs one.

**Working out the answers.** Each bar is a radio group. When the recipe has a value, the bar also posts the recipe stop **that was shown**. The server decides, for each bar:

1. A brick was posted: `kept` if this is a repeat tasting and it equals the last answer, otherwise `tapped`.
2. No brick was posted, the recipe was not hidden and a shown stop was posted: `left`, saved at the shown stop.
3. Otherwise the bar is skipped.

Save the stop that was shown even if a recipe sync has changed the estimate since. The person agreed with what they saw. So a sync never rejects a save.

**First and repeat tastings.** On the first tasting nothing is preselected. On a repeat the last answers, or typed values, are selected. Clear takes the selection off and returns to the recipe's value. "Change this tasting" on the saved page edits the same tasting; it isn't a new one. Only the latest tasting can be changed.

**Flavor words** are checkboxes, three at most, numbered as they are tapped. Picking none saves the recipe's top three as `left`, or skips the words if the recipe was hidden or has none. Order: the recipe's words, then the style's, then the unknown-dose ones. "More words" opens the full list of catalog words (135 today), alphabetical, with a filter box when JavaScript is on. Only catalog words can be saved.

**"Hide the recipe until I answer"** is off each time the form opens. It hides the recipe's brick, dot, value, reason and word tints, for each bar until that bar is answered, and sorts the words by name. Use `:has()` in CSS for the hiding, so it works without JavaScript. Saving with nothing answered shows the error in the design.

**Reasons** are open on a computer. On a phone they are open for the first three tastings ever saved, then folded behind "Why the recipe says moderate". Render them open and let JavaScript fold them.

**"Still tastes green, or burns the throat"** appears when the recipe puts Hop aroma at Pronounced or more. Like the note, it is never shown to guests.

**Without JavaScript** the form must still save. Clear is hidden, words are ranked in the order listed, and choosing more than three gives an error that keeps every answer.

**Double taps.** The form carries the new tasting's ID, made when the page is drawn. Posting an ID that already exists for that beverage leads to its saved page and changes nothing.

**Accessibility.** Each bar is a `fieldset` with a legend and native radios, so arrow keys work. Every brick is at least 44 px high to tap and names its stop to screen readers. Color is never the only signal: the recipe has a dot, the choice has its name beside the title. Focus is visible, and nothing scrolls sideways at 320 px.

### Where it is offered

- **Phone tag page (`/t/:number`).** "Taste this beer", with "Not tasted yet", is the first action while the keg on that Tap has no tasting, unless something is due: an unfinished scale check, line cleaning, or a keg at 10% or less. Then it comes last. Once tasted, it moves to the small buttons as "Taste it again". Say "Taste this" for drinks that aren't beer. Keep the page's other labels.
- **The Beverage page.** The Sensory tab becomes **Flavor**, at `/flavor`. It shows the current values, "Taste this beer", past tastings with their dates and kegs, and the existing "Why these estimates?" section. Each past tasting can be deleted, and the latest can be changed.
- **The Tap's page** links to the form.
- **The Taps list** shows the muted words "Not tasted yet" once a keg has been on for seven days without a tasting. If an earlier keg was tasted, say "Last tasted on an earlier keg". This is worked out when the page is drawn: no table, no job, no notification, and nothing under "Needs attention".

The saved page says "Guests see it on the Story now." only when that is true. If the beer isn't on tap: "Guests will see it once this is on tap." If a Mystery Tap hides the flavor: "Guests can't see this while it's a mystery." The profile is still shown there to Admin.

### What guests see

For each bar: the latest tasting's value, else the typed value before any tasting, else the recipe's estimate. A bar that was skipped keeps the recipe's estimate. Words follow the same order as one set.

- Before any tasting, if a recipe estimate is shown, one line reads "Estimated from the recipe." After a tasting, no line, label or tooltip mentions the recipe, the date or a difference.
- The radar chart, the old number bars, "Expected character" and "How this is estimated" go. The generated summary sentence stays where it is today, only when there is no description, rewritten for these labels and without alcohol warmth. Recorded process tags stay.
- Dashboard cards don't change.
- Mystery's flavor setting hides the whole profile, in HTML, JSON and accessible text, before the response is built. Process tags also need the recipe or description to be revealed, as today.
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

Add it as `flavorProfile`, null when hidden. Keep `sensory` and `flavor` and fill them from the same profile: a value is stop × 1.25, with hops from Hop aroma and sweetness from Finish. Malt and alcohol become unavailable, which clients already handle. `source` is `manual` for every value once a beer is tasted, so the JSON doesn't reveal which bars were skipped.

### The rest of the PR

- **Simulation:** taste some sample beers and leave some untasted, give one two tastings, and replace the cider's typed values with a tasting. Keep one beer with typed values only.
- **Activity:** entries for a saved, changed and deleted tasting. Never include the note.
- **Deleting:** count tastings in a beverage's deletion impact. The setting that deletes a beverage with its last Filled Keg removes its tastings too, so its help text must say so.
- **Docs:** README, architecture, operations, development and flavor-model.
- **Design system:** name the new step bar and word chip in the PR and offer to add them.

## 6. PR 4: calibration report

One Admin page, linked from the Beverages list, that answers: how close are the recipe estimates to what we taste? **The design doesn't include it.** Build it from existing table and card components, and show the operator a screenshot before asking for review.

- Compare each stored answer with **today's engine** on that beverage's current recipe, not with the stored `recipe_stop`. Then an engine change shows its effect on every past tasting at once. Show the stored comparison beside it, as "when tasted".
- One beverage counts once per bar: its earliest tasting with a `tapped` or `left` answer for that bar. Ignore `kept` answers, tastings marked still green, and beverages without an estimate for that bar.
- Keep three groups apart: **recipe hidden** (the fairest test), **recipe showing, brick tapped**, and **left as is**. Never add "left as is" to an accuracy figure.
- Cover Bitterness, Body, Finish, Hop aroma and Roast. For each: the same, one step off, two or more off, and whether the engine guesses too low or too high.
- Below ten counted beers for a bar, show counts only, and say how many more are needed.
- Nothing adjusts the engine automatically. The simulation workspace keeps its own database, so it never mixes with real tastings.

## 7. PR 5: style notes

**Blocked until the BJCP answers.** Their [reuse rules](https://www.bjcp.org/faq/i-want-to-use-your-style-guidelines-can-i/) allow names, numbers, style parameters and the overall impression to be reused, but not the full text. For brewing software they ask for permission first, with screenshots, a credit inside the app and use of the current edition. The operator sends that request. Don't state or imply permission before it arrives, and use the credit wording they ask for. The footer line in the design is a placeholder.

The current beer edition is [2021](https://www.bjcp.org/bjcp-style-guidelines/). Many recipes carry 2015 tags because Brewfather writes them.

**The data** is a hand-written table, `src/features/tasting/styles.ts`: about 23 styles, no build step, download or dependency. Each entry has the 2021 code and name, aliases, the OG, FG, IBU, color and ABV ranges, a **first and last stop** for each relevant axis, up to five catalog words, and one short sentence per axis. Write the sentences in our own words. Copy the numbers from the style's page on bjcp.org and have the operator review the table.

Start with what the corpus contains: 1D American Wheat Beer, 2A International Pale Lager, 4A Munich Helles, 4B Festbier, 4C Helles Bock, 5B Kölsch, 6A Märzen, 7A Vienna Lager, 7B Altbier, 10A Weissbier, 12A British Golden Ale, 15A Irish Red Ale, 17C Wee Heavy, 18A Blonde Ale, 18B American Pale Ale, 19A American Amber Ale, 20A American Porter, 20C Imperial Stout, 21A American IPA, 21C Hazy IPA, 24A Witbier, 25B Saison and 26D Belgian Dark Strong Ale.

**Matching** uses the beverage's style name as Tapboard shows it, so the operator's own style always wins. Fold case, accents and punctuation, then match a name or alias exactly: "New England IPA" and "Hazy IPA (New England / NEIPA)" are 21C, and "American-Style Maerzen/Oktoberfest" is 6A. Never match part of a name, the recipe's title, or a code alone: 21B means something else in each edition. Seasonal styles such as 30B and 30C depend on a base beer, so they have no entry.

**On the form**, with a match:

- The style's name and code, with "Change style" linking to where the style is edited: Info for a custom beverage, Presentation for a Brewfather one. The link is there without a match too, as "Set the style" when there is none. It can ship in PR 3.
- A thin line under each bar from the style's first to last stop, and a Style sentence under the Recipe one.
- Style words are offered and underlined. They reach guests only if someone picks them.
- One plain line when ABV, IBU or color is outside the range, at the precision shown: "Stronger than usual for the style (6–9%)." When all are inside, say so. Nothing is flagged, counted or dismissed.

Without a match, leave all of this out, including its legend entry. The style is public knowledge, so it stays visible while the recipe is hidden, but hide the beer's own IBU and the out-of-style line about it.

## 8. Checks

Run `npm run check` for every PR, and `npm run test:e2e` for PRs 3 to 5. PR 3 changes a migration and transactions, so `CLAUDE.md` also asks for a code review and a security review.

**PR 2**

- The reference results above, and each boundary just below, at and just above.
- The same output for any style, and for one hop addition split into two.
- Missing OG, FG, IBU, volume and grain give null, never 0. A real 0 IBU gives Very low.
- `node scripts/report-flavor-corpus.ts <file outside the checkout>`: report the counts and every change in words.
- v4 results, the Story and its JSON are unchanged.

**PR 3**

- A fresh database and an upgraded version 1 database, with typed values including 0, several Filled Kegs of one beer, a detached recipe and the simulation workspace. Backup and restore still work.
- Every row of the answer rules: tapped on the recipe's brick, left alone, kept, cleared, skipped, hidden and untouched, and no recipe.
- A sync between opening and saving saves what was shown. A double post makes one tasting. A bad stop, an unknown word, a fourth word, or a Filled Keg of another beverage is rejected.
- Deleting the latest tasting brings back the one before, then typed values, then the recipe.
- Guests: the estimate line before tasting and nothing after. Every Mystery combination in HTML, JSON and accessible text. The note, "still green", answers and dates never leave Admin.
- The old `sensory` and `flavor` JSON keep their shape.
- Browser: exactly one brick on for each bar, keyboard only, JavaScript off, 320 px to desktop, light and dark, and every display theme on the Story.

**PR 4:** each exclusion and group, the ten-beer limit, and a changed engine changing the result for an old tasting.

**PR 5:** every alias, no partial matches, old tags, no match, and proof that style data never reaches a public response.

## 9. Not part of this

Combining or averaging tastings, naming tasters, guests' own flavor votes, automatic tuning, reminders that notify, swipe gestures, mash temperature or titratable acidity models, and downloading style data. Ask the operator before adding any of them.

## 10. Later: v6

**Don't build any of this in v5.** The operator has agreed the direction below, not a design. It is here so that v5 doesn't block it.

**One brewer, many days: a timeline.** A beer that starts hoppy and fades should show that change. Averaging its tastings would describe a beer that never existed. So v6 shows how each bar moved from tasting to tasting, such as "Hop aroma: Saturated → Pronounced → Moderate". Guests still see the latest. This needs only what v5 already stores.

**Many people, one evening: a tasting party.** Friends taste the same keg and their answers become one result.

- Someone in Admin starts it for a keg and ends it. Guests join by scanning a code, on a guest page of their own. They never enter Admin.
- The recipe is always hidden and an untouched bar is always skipped, so nobody counts as agreeing by doing nothing. The style lines are hidden too.
- Each bar takes the **middle** answer, not the average: half Dry and half Sweet isn't Balanced. Admin also sees the spread, such as "7 of 10 said High". Words are the three picked most often.
- Nobody sees results while it runs. Once it ends, Admin sees them, and **someone in Admin must approve the result before guests see it.** Until then, guests keep seeing what they saw before. A result that is turned down changes nothing.
- An approved result is saved as **one** tasting, so twelve guests don't outweigh every other tasting of that beer.

Still to decide: how to stop one guest answering many times without identifying anyone, the fewest answers that make a result, what an even split does, and what is kept of single answers.

**What this asks of v5** is only good boundaries, with no extra columns, flags or settings:

- One registry of axes and labels, and one step bar that doesn't depend on an Admin page or session.
- One place that decides which tasting guests see.
- The rules that turn a posted form into answers are a pure function, apart from the Admin route.

v6 brings its own migration.
