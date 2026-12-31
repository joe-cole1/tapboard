import type {
  BeverageDetailView,
  BeverageListView,
  CalibrationView,
  NewBeverageView,
  RecipeFileView,
  SavedTastingView,
  TasteView,
} from "../../src/shared/web/admin-beverages.ts";
import { VesselSvg } from "../shared/components/VesselSvg.tsx";
import { BeverageDetail } from "./BeverageDetail.tsx";
import { ColourFields, GlassPicker, RecipeFileFields } from "./BeverageFields.tsx";
import {
  ActionForm,
  AdminLink,
  Badge,
  Breadcrumb,
  Field,
  secondary,
  type FormBindings,
} from "./forms.tsx";
import { Choice } from "../shared/components/Choice.tsx";
import { FilterForm, Pagination, Section, openRow } from "./parts.tsx";
import { SavedTasting, Taste } from "./Taste.tsx";
import { AdminView, type PageProps } from "./view.tsx";

const LIST = "/admin/beverages";
const API = "/api/admin/beverages";
const BEVERAGES = { label: "Beverages", href: LIST };

const STATIC_PAGES: Readonly<Record<string, string>> = {
  new: "Add beverage",
  "from-file": "Add from a file",
  calibration: "Calibration",
};

export function Beverages(page: PageProps) {
  const [, , , id, tab] = page.path.split("/");
  const heading = id === undefined ? "Beverages" : tab ? undefined : STATIC_PAGES[id];
  if (id === undefined)
    return (
      <AdminView<BeverageListView> {...page} resource={`${API}/views/list`} heading="Beverages">
        {(view, bindings) => <BeverageList view={view} {...bindings} />}
      </AdminView>
    );
  if (heading !== undefined)
    return (
      <AdminView<NewBeverageView | RecipeFileView | CalibrationView>
        {...page}
        resource={`${API}/views/${id}`}
        heading={heading}
        title={`${heading} · Beverages`}
        isLive={id === "calibration"}
      >
        {(view, bindings) =>
          id === "new" ? (
            <NewBeverage view={view as NewBeverageView} {...bindings} />
          ) : id === "from-file" ? (
            <RecipeFile view={view as RecipeFileView} {...bindings} />
          ) : (
            <Calibration view={view as CalibrationView} />
          )
        }
      </AdminView>
    );
  if (tab === "taste")
    return (
      // An open tasting keeps the estimates it started with, so it does not follow changes.
      <AdminView<TasteView>
        {...page}
        resource={`${API}/${id}/view/taste`}
        heading="Tasting"
        isLive={false}
      >
        {(view, bindings) => <Taste view={view} {...bindings} />}
      </AdminView>
    );
  if (tab === "tastings")
    return (
      <AdminView<SavedTastingView>
        {...page}
        resource={`${API}/${id}/view/tastings/${page.path.split("/")[5]}`}
        heading="Tasting"
      >
        {(view) => <SavedTasting view={view} />}
      </AdminView>
    );
  return (
    <AdminView<BeverageDetailView>
      {...page}
      resource={`${API}/${id}/view${tab ? "/" + tab : ""}`}
      heading="Beverages"
    >
      {(view, bindings) => <BeverageDetail view={view} {...bindings} />}
    </AdminView>
  );
}

const plural = (count: number, one: string) => `${count} ${one}${count === 1 ? "" : "s"}`;
const percent = (value: number | null) => (value === null ? "—" : `${value}%`);

function BeverageList({ view, ...bindings }: FormBindings & { view: BeverageListView }) {
  const { coming } = view;
  return (
    <>
      <Breadcrumb title="Beverages" />
      <header class="page-header">
        <h1>Beverages</h1>
        <p>Every beer, cider, soda or other drink you can put in a keg.</p>
      </header>
      {coming && coming.brewing.length > 0 && (
        <Section
          id="brewing-heading"
          title="Brewing"
          intro={
            <>
              On their way to a keg. Choose what guests see on the{" "}
              <AdminLink href="/admin/display/shared#bottom-line-heading">bottom line</AdminLink>.
            </>
          }
        >
          <table class="table table--library table--wide">
            <caption class="sr-only">Beverages being brewed</caption>
            <thead>
              <tr>
                {["Beverage", "Style", "Stage", "Time", "On the display"].map((heading) => (
                  <th scope="col" key={heading}>
                    {heading}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody onClick={openRow}>
              {coming.brewing.map((batch) => (
                <tr key={batch.id} data-row-href={`${LIST}/${batch.id}`}>
                  <th scope="row">
                    <a href={`${LIST}/${batch.id}`}>{batch.name}</a>
                  </th>
                  <td class="table__text" data-label="Style">
                    {batch.style || "—"}
                  </td>
                  <td data-label="Stage">{batch.stage}</td>
                  <td data-label="Time">{batch.days}</td>
                  <td class="table__text" data-label="On the display">
                    {batch.display}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </Section>
      )}
      {coming && coming.readyToKeg.length > 0 && (
        <Section
          id="ready-to-keg-heading"
          title="Ready to keg"
          intro="Completed on Brewfather, and not in a keg yet."
        >
          <table class="table table--library">
            <caption class="sr-only">Beverages ready to keg</caption>
            <thead>
              <tr>
                <th scope="col">Beverage</th>
                <th scope="col">Next</th>
              </tr>
            </thead>
            <tbody>
              {coming.readyToKeg.map((batch) => (
                <tr key={batch.beverageId}>
                  <th scope="row">
                    <a href={`${LIST}/${batch.beverageId}`}>{batch.name}</a>
                  </th>
                  <td data-label="Next">
                    <a class={secondary} href={`${LIST}/${batch.beverageId}/usage`}>
                      Fill a keg<span class="sr-only"> with {batch.name}</span>
                    </a>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
          {coming.readyToKegMore > 0 && <p class="muted">And {coming.readyToKegMore} older.</p>}
        </Section>
      )}
      <Section
        id="beverage-library-heading"
        title="All beverages"
        intro={plural(view.pagination.total, "beverage")}
        actions={[
          { label: "Calibration", href: `${LIST}/calibration` },
          { label: "Add from a file", href: `${LIST}/from-file` },
          { label: "Add beverage", href: `${LIST}/new`, primary: true },
        ]}
      >
        <FilterForm filter={view.filter} />
        {view.beverages.length === 0 ? (
          <section class="empty-state">
            <h2>{view.empty.title}</h2>
            <p>{view.empty.text}</p>
          </section>
        ) : (
          <table class="table table--library table--wide">
            <caption class="sr-only">Beverages</caption>
            <thead>
              <tr>
                {["Beverage", "Style", "ABV", "From", "In use"].map((heading) => (
                  <th scope="col" key={heading}>
                    {heading}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody onClick={openRow}>
              {view.beverages.map((beverage) => {
                const { vessel } = beverage;
                const href = `${LIST}/${beverage.id}`;
                return (
                  <tr key={beverage.id} data-row-href={href}>
                    <th scope="row">
                      <div class="library-cell">
                        <div class="library-cell__preview">
                          <VesselSvg
                            graphic={vessel.graphic}
                            color={vessel.displayColor}
                            label={vessel.accessibleLabel}
                            fillPercent={100}
                          />
                        </div>
                        <a class="library-cell__name" href={href}>
                          {beverage.name}
                        </a>
                        <span class="library-cell__type">
                          {beverage.beverageTypeLabel}
                          {beverage.fillGlass && ` · ${beverage.fillGlass}`}
                        </span>
                      </div>
                    </th>
                    <td class="table__text" data-label="Style">
                      {beverage.style || "—"}
                    </td>
                    <td data-label="ABV">{percent(beverage.abv)}</td>
                    <td data-label="From">
                      <Badge badge={{ label: beverage.source }} />
                    </td>
                    <td data-label="In use">
                      {beverage.currentUsage === 0
                        ? "Not in use"
                        : plural(beverage.currentUsage, "Filled Keg")}
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        )}
        <Pagination label="Beverage pages" pages={view.pagination} />
      </Section>
      {coming && coming.candidates.length > 0 && (
        <Section
          id="brewfather-candidates-heading"
          title="Brewfather batches you can add"
          intro="Brewfather keeps an added batch up to date. A mystery's name stays hidden from guests, also in its kegs."
        >
          <ActionForm
            {...bindings}
            leaves
            action={`${API}/brewfather/actions/link`}
            label="Add chosen batches"
            submitClass={secondary}
          >
            <table class="table table--library table--wide">
              <caption class="sr-only">Brewfather batches</caption>
              <thead>
                <tr>
                  {["Batch", "Style", "Status", "Mystery"].map((heading) => (
                    <th scope="col" key={heading}>
                      {heading}
                    </th>
                  ))}
                </tr>
              </thead>
              <tbody>
                {coming.candidates.map((candidate, row) => (
                  <tr key={candidate.sourceBatchId}>
                    <th scope="row">
                      <label class="choice">
                        <input
                          type="checkbox"
                          name={`batch${row}`}
                          value={candidate.sourceBatchId}
                        />{" "}
                        <span>
                          {candidate.name}
                          {candidate.number && <span class="muted"> Batch {candidate.number}</span>}
                        </span>
                      </label>
                    </th>
                    <td class="table__text" data-label="Style">
                      {candidate.style || "—"}
                    </td>
                    <td data-label="Status">{candidate.status}</td>
                    <td data-label="Mystery">
                      <input
                        type="checkbox"
                        name={`mystery${row}`}
                        value="true"
                        aria-label={`Keep ${candidate.name} a mystery`}
                      />
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </ActionForm>
        </Section>
      )}
      {coming && coming.notOffered.length > 0 && (
        <p class="muted">
          {coming.notOffered.join(" and ")} batches aren't offered here. Choose which to import in{" "}
          <AdminLink href="/admin/connections">Connections</AdminLink>.
        </p>
      )}
    </>
  );
}

function NewBeverage({ view, ...bindings }: FormBindings & { view: NewBeverageView }) {
  return (
    <>
      <Breadcrumb title="Add beverage" parents={[BEVERAGES]} />
      <header class="page-header">
        <h1>Add beverage</h1>
        <p>Only the name is required. You can add the rest later.</p>
      </header>
      <ActionForm
        {...bindings}
        action={`${API}/actions/create`}
        label="Add beverage"
        after={
          <AdminLink class={secondary} href={LIST}>
            Cancel
          </AdminLink>
        }
      >
        <Section id="new-beverage-basics" title="Basics">
          <div class="auto-grid auto-grid--sm">
            <Field label="Name">
              <input name="name" maxLength={160} required />
            </Field>
            <Field label="Type">
              <select name="beverageType">
                {view.beverageTypes.map((type) => (
                  <Choice key={type.value} value={type.value} selected={type.value === "beer"}>
                    {type.label}
                  </Choice>
                ))}
              </select>
            </Field>
            <Field label="Style">
              <input name="style" maxLength={120} />
            </Field>
            <Field label="ABV (%)">
              <input name="abv" type="number" min="0" max="100" step="0.1" />
            </Field>
          </div>
        </Section>
        <Section id="new-beverage-presentation" title="Presentation">
          <div class="auto-grid auto-grid--sm">
            <Field label="IBU">
              <input name="ibu" type="number" min="0" max="2000" step="0.1" />
            </Field>
            <Field label="Original gravity">
              <input name="og" type="number" min="0.5" max="2" step="0.001" />
            </Field>
            <Field label="Final gravity">
              <input name="fg" type="number" min="0.5" max="2" step="0.001" />
            </Field>
            <Field label="Density">
              <input name="manualDensityOverride" type="number" min="0.5" max="2" step="0.001" />
            </Field>
          </div>
          <ColourFields picker={view.colourPicker} />
          <GlassPicker label="Fill glass" selected="" options={view.glasses} />
          <Field label="Description">
            <textarea name="description" maxLength={4000} rows={4} />
          </Field>
        </Section>
        <details class="disclosure">
          <summary>
            Advanced settings<small>Custom recipe.</small>
          </summary>
          <h3>Custom recipe</h3>
          <p class="muted">
            Written as JSON with the keys <code>notes</code>, <code>ingredients</code> and{" "}
            <code>steps</code>. Leave it blank to add it later.
          </p>
          <Field label="Recipe JSON">
            <textarea
              name="recipeJson"
              rows={14}
              spellcheck={false}
              placeholder={'{\n  "notes": "",\n  "ingredients": [],\n  "steps": []\n}'}
            />
          </Field>
        </details>
      </ActionForm>
    </>
  );
}

function RecipeFile({ view, ...bindings }: FormBindings & { view: RecipeFileView }) {
  const { file } = view;
  return (
    <>
      <Breadcrumb title="Add from a file" parents={[BEVERAGES]} />
      <header class="page-header">
        <h1>Add from a file</h1>
        <p>Turn the recipes in a file into beverages.</p>
      </header>
      {file ? (
        <Section
          id="file-recipes-heading"
          title="Choose recipes"
          intro={`${file.format} file with ${plural(file.rows.length, "recipe")}. Nothing is added until you press the button.`}
        >
          <ActionForm
            {...bindings}
            action={`${API}/from-file/actions/add`}
            fields={{ file: file.id }}
            label="Add chosen recipes"
            after={
              <AdminLink class={secondary} href={`${LIST}/from-file`}>
                Another file
              </AdminLink>
            }
          >
            <table class="table table--library table--wide">
              <caption class="sr-only">Recipes in the file</caption>
              <thead>
                <tr>
                  {["Recipe", "Style", "ABV", "Note"].map((heading) => (
                    <th scope="col" key={heading}>
                      {heading}
                    </th>
                  ))}
                </tr>
              </thead>
              <tbody>
                {file.rows.map((recipe) =>
                  recipe.problem !== null ? (
                    <tr key={recipe.row}>
                      <th scope="row">{recipe.name}</th>
                      <td class="table__text" data-label="Style">
                        —
                      </td>
                      <td data-label="ABV">—</td>
                      <td class="table__text" data-label="Note">
                        {recipe.problem}
                      </td>
                    </tr>
                  ) : (
                    <tr key={recipe.row}>
                      <th scope="row">
                        <label class="choice">
                          <input
                            type="checkbox"
                            name={`recipe${recipe.row}`}
                            value="true"
                            defaultChecked={recipe.chosen}
                          />{" "}
                          <span>{recipe.name}</span>
                        </label>
                      </th>
                      <td class="table__text" data-label="Style">
                        {recipe.style || "—"}
                      </td>
                      <td data-label="ABV">{percent(recipe.abv)}</td>
                      <td class="table__text" data-label="Note">
                        {recipe.addedAs ? (
                          <>
                            Already added as{" "}
                            <a href={`${LIST}/${recipe.addedAs.id}`}>{recipe.addedAs.name}</a>
                          </>
                        ) : recipe.repeated ? (
                          "Twice in this file"
                        ) : (
                          "New"
                        )}
                      </td>
                    </tr>
                  ),
                )}
              </tbody>
            </table>
          </ActionForm>
        </Section>
      ) : (
        <>
          {view.gone && <p role="status">That file is no longer waiting. Choose it again.</p>}
          <ActionForm
            {...bindings}
            action={`${API}/actions/from-file`}
            label="Read file"
            after={
              <AdminLink class={secondary} href={LIST}>
                Cancel
              </AdminLink>
            }
          >
            <RecipeFileFields maxBytes={view.maxFileBytes} />
            <p class="muted">
              BeerXML, BeerJSON or a Brewfather JSON export, up to 5 MiB, with one or more recipes.
              In BeerSmith: File → Export → BeerXML. Brewing notes and brewer names aren't kept.
            </p>
          </ActionForm>
        </>
      )}
    </>
  );
}

type ComparisonCounts = CalibrationView["bars"][number]["today"];

function Comparison({ label, counts }: { label: string; counts: ComparisonCounts }) {
  return (
    <td data-label={label}>
      <strong>
        {counts.n} {counts.n === 1 ? "beer" : "beers"}
      </strong>
      {counts.n < 10 && ` · ${10 - counts.n} more needed`}
      {counts.n > 0 && (
        <>
          <span class="calibration-line">
            {counts.exact} exact
            {counts.n >= 10 && ` (${Math.round((100 * counts.exact) / counts.n)}%)`} ·{" "}
            {counts.oneOff} one off · {counts.twoPlus} two or more off
          </span>
          <span class="calibration-line calibration-line--meta">
            {counts.tooLow} too low · {counts.tooHigh} too high
          </span>
        </>
      )}
      {counts.missingEstimate > 0 && (
        <span class="calibration-line calibration-line--meta">
          {counts.missingEstimate} {counts.missingEstimate === 1 ? "beer" : "beers"} without{" "}
          {label === "Today" ? "a current estimate" : "a stored estimate"}
        </span>
      )}
    </td>
  );
}

function Calibration({ view }: { view: CalibrationView }) {
  return (
    <>
      <Breadcrumb title="Calibration" parents={[BEVERAGES]} />
      <header class="page-header">
        <h1>Calibration</h1>
        <p>
          One answer per beer and bar, across all tasting modes. Percentages start at 10 beers per
          comparison.
        </p>
      </header>
      {view.hasEligibleAnswers ? (
        <>
          {[
            {
              id: "calibration-all",
              title: "All tasting modes",
              intro: "Includes answers given with guidance and recipe predictions left as is.",
              isAll: true,
            },
            {
              id: "calibration-blind",
              title: "Blind answers",
              intro: "Answers given with both engine predictions and BJCP style guidance off.",
              isAll: false,
            },
          ].map(({ isAll, ...group }) => (
            <Section key={group.id} {...group}>
              <table class="table calibration-table">
                <caption class="sr-only">
                  {group.title} compared with current and stored estimates
                </caption>
                <thead>
                  <tr>
                    <th scope="col">Bar</th>
                    <th scope="col">Today</th>
                    <th scope="col">When tasted</th>
                  </tr>
                </thead>
                <tbody>
                  {view.bars.map((bar) => (
                    <tr key={bar.axis}>
                      <th scope="row">
                        {bar.label}
                        {isAll && bar.styleOnly > 0 && (
                          <>
                            <br />
                            <small>{bar.styleOnly} with style guidance only</small>
                          </>
                        )}
                      </th>
                      <Comparison label="Today" counts={isAll ? bar.allToday : bar.today} />
                      <Comparison
                        label="When tasted"
                        counts={isAll ? bar.allWhenTasted : bar.whenTasted}
                      />
                    </tr>
                  ))}
                </tbody>
              </table>
            </Section>
          ))}
          <Section
            id="calibration-visible"
            title="With the recipe showing"
            intro="How tastings with predictions on responded to the stored estimate."
          >
            <table class="table table--wide calibration-table">
              <caption class="sr-only">Counts for answers given with the recipe showing</caption>
              <thead>
                <tr>
                  {[
                    "Bar",
                    "Left as is",
                    "Tapped same",
                    "Tapped higher",
                    "Tapped lower",
                    "No stored estimate",
                  ].map((heading) => (
                    <th scope="col" key={heading}>
                      {heading}
                    </th>
                  ))}
                </tr>
              </thead>
              <tbody>
                {view.bars.map(({ axis, label, visible }) => (
                  <tr key={axis}>
                    <th scope="row">{label}</th>
                    <td data-label="Left as is">{visible.left}</td>
                    <td data-label="Tapped same">{visible.tappedSame}</td>
                    <td data-label="Tapped higher">{visible.tappedHigher}</td>
                    <td data-label="Tapped lower">{visible.tappedLower}</td>
                    <td data-label="No stored estimate">{visible.missingStored}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </Section>
          {view.evidence.length > 0 && (
            <Section id="calibration-evidence-heading" title="Details">
              <details class="disclosure">
                <summary>Recipe evidence</summary>
                <ul class="compact-list">
                  {view.evidence.map((beer) => (
                    <li key={beer.id}>
                      <a href={`${LIST}/${beer.id}/flavor`}>{beer.name}</a>
                      <ul class="compact-list">
                        {beer.bars.map((bar) => (
                          <li key={bar.axis}>
                            <strong>{bar.axis}</strong>
                            {bar.estimateDiffers &&
                              " · Current estimate differs from stored estimate"}
                            {bar.recipeSavedSinceTasting && " · Recipe saved since tasting"}
                          </li>
                        ))}
                      </ul>
                    </li>
                  ))}
                </ul>
                <p class="muted">
                  A source snapshot can change because of batch facts or details. A stop can change
                  because of the recipe, its numbers, the catalog, or the engine.
                </p>
              </details>
            </Section>
          )}
        </>
      ) : (
        <Section id="calibration-empty" class="card stack" title="No calibration answers yet">
          {view.hasTastings && (
            <p class="muted">
              There are tastings, but none has an eligible beer answer for these bars.
            </p>
          )}
          <p>Save a tasting for a beer to compare it with the recipe estimates.</p>
          <div class="cluster">
            <a class={secondary} href={LIST}>
              Back to Beverages
            </a>
          </div>
        </Section>
      )}
      <details class="disclosure">
        <summary>How these counts work</summary>
        <p>
          Each bar uses the earliest eligible answer for each beer. Green tastings are excluded. A
          later kept answer may confirm a green tasting if the surviving history connects them
          without a gap.
        </p>
        <p>
          Today uses the current recipe and engine. When tasted uses the estimate saved with the
          answer. Each comparison counts the beers for which its estimate is available. Too low and
          too high describe the direction of the recipe estimate.
        </p>
        <p>
          With predictions on, leaving an estimated bar as is counts as agreement, including None
          and Subtle. A tapped answer counts as the same, higher or lower than the stored estimate.
        </p>
        <p>
          When predictions are off, the server stores the recipe estimate at save time for each
          answered bar.
        </p>
        <p>
          Agreement across all modes includes accepted recipe predictions. The blind breakdown
          counts answers given with both kinds of guidance off. Flavor can change with age and
          between Filled Kegs.
        </p>
      </details>
    </>
  );
}
