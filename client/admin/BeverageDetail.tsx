import { useRef } from "preact/hooks";
import type { BeverageDetailView, StyleChoice } from "../../src/shared/web/admin-beverages.ts";
import { FlavorProfile } from "../shared/components/FlavorProfile.tsx";
import { ColourForms, GlassPicker, RecipeFileFields } from "./BeverageFields.tsx";
import {
  ActionForm,
  AdminLink,
  Badge,
  Breadcrumb,
  danger,
  Field,
  primary,
  secondary,
  Toggle,
  type FormBindings,
} from "./forms.tsx";
import { Choice } from "../shared/components/Choice.tsx";
import { Confirmation, Ratings, Section, Tabs } from "./parts.tsx";

type Tab<Name extends BeverageDetailView["tab"]> = FormBindings & {
  view: Extract<BeverageDetailView, { tab: Name }>;
  /** The beverage's page, and where its forms save. */
  base: string;
  action: string;
};

export function BeverageDetail({ view, ...bindings }: FormBindings & { view: BeverageDetailView }) {
  const { beverage, header, tabs } = view;
  const base = `/admin/beverages/${beverage.id}`;
  const props = { base, action: `/api${base}/actions`, ...bindings };
  return (
    <>
      <Breadcrumb
        title={
          view.tab === "info" ? header.title : tabs.items.find(({ current }) => current)!.label
        }
        parents={[
          { label: "Beverages", href: "/admin/beverages" },
          ...(view.tab === "info" ? [] : [{ label: header.title, href: base }]),
        ]}
      />
      <header class="page-header">
        <div class="page-header__title">
          <svg
            class="beverage-color-cue"
            viewBox="0 0 10 10"
            aria-hidden="true"
            focusable="false"
            data-beverage-colour-cue
          >
            <circle cx="5" cy="5" r="5" fill={header.colourCue} />
          </svg>
          <h1>{header.title}</h1>
        </div>
        <Badge badge={header.badge} />
        <p class="muted">
          Last updated <time dateTime={beverage.updatedAt}>{beverage.updatedAtLabel}</time>
        </p>
      </header>
      <Tabs tabs={tabs} />
      {view.tab === "info" ? (
        <Info view={view} {...props} />
      ) : view.tab === "presentation" ? (
        <Presentation view={view} {...props} />
      ) : view.tab === "usage" ? (
        <Usage view={view} {...props} />
      ) : view.tab === "recipe" ? (
        <Recipe view={view} {...props} />
      ) : view.tab === "flavor" ? (
        <Flavor view={view} {...props} />
      ) : (
        <Delete view={view} {...props} />
      )}
    </>
  );
}

const filledKegs = (count: number) => `${count} Filled Keg${count === 1 ? "" : "s"}`;
const gravity = (value: number | null) => (value === null ? "—" : value.toFixed(3));

function Info({ view, base, action, ...bindings }: Tab<"info">) {
  const { beverage, brewing, usage, values } = view;
  const { linked, updatedAt } = beverage;
  // The brewing stage is a record of its own, so its saves must not move the beverage's revision.
  const brewingRevision = useRef<FormBindings["revision"]["current"]>(undefined);
  return (
    <>
      <Section id="beverage-info-heading" title="Info">
        <dl class="key-value-list">
          <div>
            <dt>Comes from</dt>
            <dd>{linked ? "Brewfather" : "Added here"}</dd>
          </div>
          {view.lastSyncedAtLabel && (
            <div>
              <dt>Last synced</dt>
              <dd>{view.lastSyncedAtLabel}</dd>
            </div>
          )}
          <div>
            <dt>In use</dt>
            <dd>{usage.current === 0 ? "Not in use" : filledKegs(usage.current)}</dd>
          </div>
        </dl>
        {linked ? (
          <>
            <p class="muted">
              Brewfather supplies these values. Change any of them for this beverage on{" "}
              <a href={`${base}/presentation`}>Presentation</a>.
            </p>
            <dl class="key-value-list">
              <div>
                <dt>Type and style</dt>
                <dd>
                  {values.beverageTypeLabel}
                  {values.style && ` · ${values.style}`}
                </dd>
              </div>
              <div>
                <dt>ABV</dt>
                <dd>{values.abv === null ? "—" : `${values.abv}%`}</dd>
              </div>
              <div>
                <dt>IBU</dt>
                <dd>{values.ibu ?? "—"}</dd>
              </div>
              <div>
                <dt>Original gravity</dt>
                <dd>{gravity(values.og)}</dd>
              </div>
              <div>
                <dt>Final gravity</dt>
                <dd>{gravity(values.fg)}</dd>
              </div>
              <div>
                <dt>SRM</dt>
                <dd>{values.srm ?? "—"}</dd>
              </div>
            </dl>
          </>
        ) : (
          <ActionForm
            {...bindings}
            action={`${action}/update`}
            fields={{ updatedAt }}
            label="Save details"
            submitClass={secondary}
            autosave
          >
            <div class="auto-grid auto-grid--sm">
              <Field label="Name">
                <input name="name" defaultValue={values.name} maxLength={160} required />
              </Field>
              <Field label="Type">
                <select name="beverageType">
                  {view.beverageTypes.map((type) => (
                    <Choice
                      key={type.value}
                      value={type.value}
                      selected={values.beverageType === type.value}
                    >
                      {type.label}
                    </Choice>
                  ))}
                </select>
              </Field>
              <Field label="Style">
                <input name="style" defaultValue={values.style ?? ""} maxLength={120} />
              </Field>
              <Field label="ABV (%)">
                <input
                  name="abv"
                  type="number"
                  min="0"
                  max="100"
                  step="0.1"
                  defaultValue={values.abv ?? ""}
                />
              </Field>
              <Field label="IBU">
                <input
                  name="ibu"
                  type="number"
                  min="0"
                  max="2000"
                  step="0.1"
                  defaultValue={values.ibu ?? ""}
                />
              </Field>
              <Field label="Original gravity">
                <input
                  name="og"
                  type="number"
                  min="0.5"
                  max="2"
                  step="0.001"
                  defaultValue={values.og ?? ""}
                />
              </Field>
              <Field label="Final gravity">
                <input
                  name="fg"
                  type="number"
                  min="0.5"
                  max="2"
                  step="0.001"
                  defaultValue={values.fg ?? ""}
                />
              </Field>
              <Field label="Density">
                <input
                  name="manualDensityOverride"
                  type="number"
                  min="0.5"
                  max="2"
                  step="0.001"
                  defaultValue={values.manualDensityOverride ?? ""}
                />
              </Field>
            </div>
          </ActionForm>
        )}
      </Section>
      <Section
        id="beverage-brewing-heading"
        title="Brewing"
        intro="Before it is in a keg, this beverage can be on the display's bottom line."
      >
        <dl class="key-value-list">
          <div>
            <dt>Stage</dt>
            <dd>{brewing.status}</dd>
          </div>
        </dl>
        <ActionForm
          {...bindings}
          revision={brewingRevision}
          action={`${action}/brewing`}
          fields={{ updatedAt: brewing.revision }}
          label="Save brewing"
          submitClass={secondary}
          autosave
        >
          {!linked && (
            <div class="auto-grid auto-grid--sm">
              <Field label="Stage">
                <select name="stage">
                  <Choice value="none" selected={brewing.stage === null}>
                    Not brewing
                  </Choice>
                  {brewing.stages.map((stage) => (
                    <Choice
                      key={stage.value}
                      value={stage.value}
                      selected={brewing.stage === stage.value}
                    >
                      {stage.label}
                    </Choice>
                  ))}
                </select>
              </Field>
              <Field label="Since" help="Empty means today. A new stage starts today too.">
                <input name="since" type="date" defaultValue={brewing.since ?? ""} />
              </Field>
            </div>
          )}
          <div class="auto-grid auto-grid--sm">
            <Toggle name="hidden" checked={brewing.hidden}>
              Keep off the bottom line
            </Toggle>
            <Toggle name="mystery" checked={brewing.mystery}>
              Mystery
            </Toggle>
          </div>
          <p class="muted">
            A mystery shows as "Mystery beer", and kegs filled from now on start as a mystery.
          </p>
        </ActionForm>
      </Section>
      {linked && (
        <Section
          id="brewfather-link-heading"
          title="Brewfather link"
          intro="Unlinking keeps the beverage, its Filled Kegs and its values. Brewfather stops updating it."
        >
          <ActionForm
            {...bindings}
            leaves
            action={`${action}/unlink`}
            fields={{ updatedAt }}
            label="Unlink"
            submitClass={secondary}
          />
        </Section>
      )}
      {view.styleChoice && (
        <TastingStyle
          choice={view.styleChoice}
          action={action}
          fields={{ updatedAt, returnTo: "info" }}
          {...bindings}
        />
      )}
    </>
  );
}

/** The BJCP style that tastings are guided by, which can differ from the style guests read. */
export function StylePicker({
  choice,
  action,
  fields,
  ...bindings
}: FormBindings & { choice: StyleChoice; action: string; fields: Record<string, string> }) {
  return (
    <details class="disclosure tasting-style-picker">
      <summary>
        {choice.selected || choice.automatic
          ? "Change BJCP tasting style"
          : "Set BJCP tasting style"}
      </summary>
      <ActionForm
        {...bindings}
        action={`${action}/tasting-style`}
        fields={fields}
        label="Save BJCP style"
        submitClass={secondary}
      >
        <Field label="BJCP style">
          <select name="style">
            <Choice value="" selected={choice.selected === null}>
              Automatic{choice.automatic && ` · ${choice.automatic.name}`}
            </Choice>
            {choice.options.map((option) => (
              <Choice
                key={option.code}
                value={option.code}
                selected={option.code === choice.selected}
              >
                {option.name} ({option.code})
              </Choice>
            ))}
          </select>
        </Field>
      </ActionForm>
    </details>
  );
}

function TastingStyle(
  props: FormBindings & { choice: StyleChoice; action: string; fields: Record<string, string> },
) {
  return (
    <Section
      id="tasting-style-heading"
      title="BJCP tasting style"
      intro="Private to Admin for tasting guidance; never shown to guests."
    >
      <StylePicker {...props} />
    </Section>
  );
}

type Override = NonNullable<
  Extract<BeverageDetailView, { tab: "presentation" }>["overrides"]
>[number];

const OVERRIDE_LABELS: Readonly<Record<Override["field"], string>> = {
  name: "Name",
  beverageType: "Type",
  style: "Style",
  abv: "ABV",
  ibu: "IBU",
  og: "Original gravity",
  fg: "Final gravity",
  description: "Description",
  fillGlass: "Fill glass",
  manualDensityOverride: "Density",
};

const NUMBER_LIMITS: Readonly<
  Partial<Record<Override["field"], { min: string; max: string; step: string }>>
> = {
  abv: { min: "0", max: "100", step: "0.1" },
  ibu: { min: "0", max: "2000", step: "0.1" },
  og: { min: "0.5", max: "2", step: "0.001" },
  fg: { min: "0.5", max: "2", step: "0.001" },
  manualDensityOverride: { min: "0.5", max: "2", step: "0.001" },
};

/** One value of a linked beverage: Brewfather's, none, or the operator's own. */
function OverrideFields({
  override,
  types,
  glasses,
}: {
  override: Override;
  types: Tab<"presentation">["view"]["beverageTypes"];
  glasses: Tab<"presentation">["view"]["glasses"];
}) {
  const { field, value } = override;
  const mode = `${field}Mode`;
  const limits = NUMBER_LIMITS[field];
  return (
    <fieldset
      class="fieldset"
      // A value typed here is meant to be used.
      onInput={(event) => {
        const target = event.target as HTMLInputElement;
        const select = target.form?.elements.namedItem(mode);
        if (target.name === field && target.value && select instanceof HTMLSelectElement)
          select.value = "value";
      }}
    >
      <legend>{OVERRIDE_LABELS[field]}</legend>
      <p>
        <strong>From recipe:</strong> {override.source}
      </p>
      <p>
        <strong>Used by Tapboard:</strong> {override.used}
      </p>
      <Field label="Use">
        <select name={mode}>
          <Choice value="inherit" selected={override.mode === "inherit"}>
            The recipe's value
          </Choice>
          {override.canClear && (
            <Choice value="clear" selected={override.mode === "clear"}>
              Nothing
            </Choice>
          )}
          <Choice value="value" selected={override.mode === "value"}>
            Your value
          </Choice>
        </select>
      </Field>
      {field === "fillGlass" ? (
        <GlassPicker label="Your glass" selected={value} options={glasses} />
      ) : field === "beverageType" ? (
        <Field label="Your value">
          <select name={field}>
            {types.map((type) => (
              <Choice key={type.value} value={type.value} selected={type.value === value}>
                {type.label}
              </Choice>
            ))}
          </select>
        </Field>
      ) : field === "description" ? (
        <Field label="Your value">
          <textarea name={field} maxLength={4000} defaultValue={value} />
        </Field>
      ) : limits ? (
        <Field label="Your value">
          <input name={field} type="number" {...limits} defaultValue={value} />
        </Field>
      ) : (
        <Field label="Your value">
          <input name={field} maxLength={field === "name" ? 160 : 120} defaultValue={value} />
        </Field>
      )}
    </fieldset>
  );
}

function Presentation({ view, action, ...bindings }: Tab<"presentation">) {
  const { beverage, overrides, values } = view;
  const { linked, updatedAt } = beverage;
  return (
    <>
      <Section
        id="presentation-heading"
        title="Presentation"
        intro={
          linked
            ? "Brewfather supplies each value. Use your own for this beverage, or follow Brewfather again."
            : "How this beverage appears on the display."
        }
      >
        {!linked ? (
          <ActionForm
            {...bindings}
            action={`${action}/update`}
            fields={{ updatedAt }}
            label="Save presentation"
            submitClass={secondary}
            autosave
          >
            <GlassPicker
              label="Fill glass"
              selected={values.fillGlass ?? ""}
              options={view.glasses}
            />
            <Field label="Description">
              <textarea
                name="description"
                maxLength={4000}
                rows={4}
                defaultValue={values.description ?? ""}
              />
            </Field>
          </ActionForm>
        ) : (
          overrides && (
            <ActionForm
              {...bindings}
              action={`${action}/presentation`}
              fields={{ updatedAt }}
              label="Save"
              submitClass={secondary}
              autosave
            >
              <div class="auto-grid auto-grid--lg source-control-grid">
                {overrides.map((override) => (
                  <OverrideFields
                    key={override.field}
                    override={override}
                    types={view.beverageTypes}
                    glasses={view.glasses}
                  />
                ))}
              </div>
            </ActionForm>
          )
        )}
      </Section>
      <Section id="display-colour-heading" title="Display color" intro={view.colourIntro}>
        <ColourForms
          picker={view.colourPicker}
          action={`${action}/${linked ? "presentation" : "update"}`}
          updatedAt={updatedAt}
          {...bindings}
        />
      </Section>
      {view.styleChoice && (
        <TastingStyle
          choice={view.styleChoice}
          action={action}
          fields={{ updatedAt, returnTo: "presentation" }}
          {...bindings}
        />
      )}
    </>
  );
}

function Usage({ view, action, ...bindings }: Tab<"usage">) {
  return (
    <>
      <Section
        id="fill-heading"
        title="Current usage"
        intro={`In ${filledKegs(view.usage.total)} so far.`}
        actions={[{ label: "Keg Room", href: "/admin/keg-room" }]}
      >
        {view.currentFills.length > 0 ? (
          <table class="table table--wide">
            <caption class="sr-only">Current Filled Kegs</caption>
            <thead>
              <tr>
                {["Filled Keg", "Where it is", "Tap", "Fill date"].map((heading) => (
                  <th scope="col" key={heading}>
                    {heading}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              {view.currentFills.map((fill) => (
                <tr key={fill.id}>
                  <th scope="row">
                    <AdminLink href={`/admin/keg-room/fills/${fill.id}`}>
                      Keg {fill.kegNumber}
                      {fill.kegLabel && ` — ${fill.kegLabel}`}
                    </AdminLink>
                  </th>
                  <td data-label="Where it is">
                    <Badge badge={fill.badge} />
                  </td>
                  <td data-label="Tap">
                    {fill.tapId ? (
                      <AdminLink href={`/admin/taps/${fill.tapId}`}>Tap {fill.tapNumber}</AdminLink>
                    ) : (
                      "—"
                    )}
                  </td>
                  <td data-label="Fill date">{fill.fillDate}</td>
                </tr>
              ))}
            </tbody>
          </table>
        ) : (
          <p class="muted">No current Filled Kegs use this beverage.</p>
        )}
      </Section>
      <Section
        id="ratings-heading"
        title="Guest ratings"
        intro="Every Filled Keg of this beverage together."
      >
        <Ratings caption="Ratings of this beverage" table={view.ratings} />
      </Section>
      <Section id="new-fill-heading" title="Add Filled Keg">
        {view.availableKegs.length === 0 ? (
          <p class="muted">
            There is no empty Keg to fill.{" "}
            <AdminLink href="/admin/keg-room/kegs/new">Add Keg</AdminLink>.
          </p>
        ) : (
          <ActionForm {...bindings} leaves action={`${action}/create-fill`} label="Add Filled Keg">
            <div class="auto-grid auto-grid--sm">
              <Field label="Keg">
                <select name="kegId" required>
                  <option value="">Choose a Keg</option>
                  {view.availableKegs.map((keg) => (
                    <option key={keg.id} value={keg.id}>
                      Keg {keg.kegNumber}
                      {keg.label && ` — ${keg.label}`}
                    </option>
                  ))}
                </select>
              </Field>
              <Field label="Fill date">
                <input name="fillDate" type="date" />
              </Field>
            </div>
          </ActionForm>
        )}
      </Section>
    </>
  );
}

function SourceRecipe({
  recipe,
  fallback,
  isDetailed = false,
}: {
  recipe: Tab<"recipe">["view"]["sourceRecipes"][number];
  fallback: string;
  isDetailed?: boolean;
}) {
  return (
    <article class="source-recipe">
      <h3>{recipe.title || fallback}</h3>
      {isDetailed && recipe.isPartial && <p class="muted">Some recipe details are missing.</p>}
      {isDetailed && recipe.notes && <p>{recipe.notes}</p>}
      <ul>
        {recipe.ingredients.map((ingredient, index) => (
          <li key={index}>
            {ingredient.name}
            {ingredient.amount !== null && ` — ${ingredient.amount}`}
          </li>
        ))}
      </ul>
    </article>
  );
}

function Recipe({ view, action, ...bindings }: Tab<"recipe">) {
  const { beverage, customRecipeJson, recipeImport, sourceRecipes } = view;
  return (
    <>
      {recipeImport === "imported" || recipeImport === "source" ? (
        <Section
          id="recipe-import-heading"
          title={recipeImport === "imported" ? "Imported recipe" : "Brewfather recipe"}
          intro={
            recipeImport === "imported"
              ? "Read-only and permanent. To use a different recipe, add another beverage and import it there."
              : "Read-only recipe kept from the beverage's earlier Brewfather link."
          }
        >
          {sourceRecipes.map((recipe, index) => (
            <SourceRecipe key={index} recipe={recipe} fallback="Imported recipe" />
          ))}
        </Section>
      ) : recipeImport === "available" ? (
        <Section
          id="recipe-import-heading"
          title="Import recipe file"
          intro="A Brewfather batch or recipe JSON export, a BeerJSON file or a BeerXML file (in BeerSmith: File → Export → BeerXML), up to 5 MiB and one recipe per file. Tapboard keeps a cleaned copy for the recipe sheet and flavor guidance. The import is permanent."
        >
          <ActionForm
            {...bindings}
            leaves
            action={`${action}/recipe-import`}
            fields={{ updatedAt: beverage.updatedAt }}
            label="Import recipe"
            submitClass={secondary}
          >
            <RecipeFileFields maxBytes={view.maxFileBytes} />
          </ActionForm>
        </Section>
      ) : (
        recipeImport === "unavailable" && (
          <Section
            id="recipe-import-heading"
            title="Import recipe file"
            intro="This beverage has an editable custom recipe, so a recipe file can't be imported. Remove the custom recipe below to import a file instead."
          />
        )
      )}
      {customRecipeJson !== null ? (
        <Section
          id="recipe-heading"
          title="Custom recipe"
          intro="Ingredients, steps and notes, written as JSON."
        >
          <p class="muted">
            Use the keys <code>notes</code>, <code>ingredients</code> and <code>steps</code>. Leave
            it blank to remove the recipe.
          </p>
          <ActionForm
            {...bindings}
            action={`${action}/recipe`}
            fields={{ updatedAt: beverage.updatedAt }}
            label="Save custom recipe"
            submitClass={secondary}
            autosave
          >
            <Field label="Recipe JSON">
              <textarea
                name="recipeJson"
                rows={16}
                spellcheck={false}
                defaultValue={customRecipeJson}
              />
            </Field>
          </ActionForm>
        </Section>
      ) : (
        <Section
          id="source-recipe-heading"
          title="Brewfather recipe"
          intro={sourceRecipes.length > 0 && "Read-only, from the linked Brewfather batch."}
        >
          {sourceRecipes.length > 0 ? (
            sourceRecipes.map((recipe, index) => (
              <SourceRecipe key={index} recipe={recipe} fallback="Brewfather recipe" isDetailed />
            ))
          ) : (
            <p class="muted">The linked Brewfather batch has no recipe to show yet.</p>
          )}
        </Section>
      )}
    </>
  );
}

function Flavor({ view, base, ...bindings }: Tab<"flavor">) {
  const { beverage, details, history, profile } = view;
  return (
    <>
      <div class="taste-sheet">
        {profile ? <FlavorProfile profile={profile} /> : <p class="muted">Nothing to show yet.</p>}
        <div class="cluster">
          <a class={primary} href={`${base}/taste`}>
            {history.length > 0 ? "Taste it again" : view.beer ? "Taste this beer" : "Taste this"}
          </a>
          <AdminLink class={secondary} href={`/admin/tasting-parties?beverage=${beverage.id}`}>
            Start tasting party
          </AdminLink>
          <AdminLink class={secondary} href={`/admin/tastings/solo/start?beverage=${beverage.id}`}>
            Fill in a BJCP scoresheet
          </AdminLink>
          <AdminLink class={secondary} href={`/admin/tastings/history?beverage=${beverage.id}`}>
            Party history
          </AdminLink>
        </div>
      </div>
      <Section id="past-tastings-heading" title="Past tastings">
        {history.length === 0 ? (
          <p class="muted">Not tasted yet</p>
        ) : (
          <div class="stack">
            {history.map((tasting, index) => (
              <article class="card" key={tasting.id}>
                <div class="header-row">
                  <h3>
                    {tasting.date} ·{" "}
                    {tasting.kegNumber === null ? "No keg" : `Keg ${tasting.kegNumber}`}
                    {!tasting.isPublic && " · Private"}
                  </h3>
                  {index === 0 && (
                    <a class={secondary} href={`${base}/taste?tasting=${tasting.id}`}>
                      Change this tasting
                    </a>
                  )}
                </div>
                <details class="disclosure">
                  <summary>Delete this tasting permanently</summary>
                  <ActionForm
                    {...bindings}
                    leaves
                    action={`/api${base}/tastings/${tasting.id}/actions/delete`}
                    fields={{ revision: tasting.updatedAt }}
                    label="Delete tasting"
                    submitClass={danger}
                  />
                </details>
              </article>
            ))}
          </div>
        )}
      </Section>
      {details && (
        <Section
          id="sensory-why-heading"
          title="Why these estimates?"
          intro="Estimates from the recipe, not tasting notes."
        >
          <h3>What the estimate uses</h3>
          <table class="table">
            <caption class="sr-only">What the estimate uses</caption>
            <thead>
              <tr>
                <th scope="col">Detail</th>
                <th scope="col">Value</th>
                <th scope="col">Source</th>
              </tr>
            </thead>
            <tbody>
              {details.scalars.map((scalar) => (
                <tr key={scalar.label}>
                  <th scope="row">{scalar.label}</th>
                  <td data-label="Value">{scalar.valueLabel}</td>
                  <td data-label="Source">
                    {scalar.provenanceLabel}
                    {scalar.limitations.length > 0 && (
                      <>
                        <br />
                        <small>{scalar.limitations.join("; ")}</small>
                      </>
                    )}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
          <h3>Ingredients recognized</h3>
          <ul>
            {details.coverage.map((group) => (
              <li key={group.label}>
                {group.label}:{" "}
                {group.present
                  ? `${group.resolvedCount ?? 0} of ${group.acceptedCount ?? 0}`
                  : "Not in the recipe"}
                {group.classifiedFraction !== null &&
                  ` · ${Math.round(group.classifiedFraction * 100)}% by weight`}
              </li>
            ))}
          </ul>
          <dl class="key-value-list">
            {details.reasons.map((reason) => (
              <div key={reason.label}>
                <dt>{reason.label}</dt>
                <dd>{reason.text}</dd>
              </div>
            ))}
          </dl>
          {details.catalogGaps.length > 0 && (
            <>
              <h3>Ingredients not in the flavor catalog</h3>
              <p class="muted">Tapboard has no flavor words for these yet.</p>
              <ul>
                {details.catalogGaps.map((gap) => (
                  <li key={gap}>{gap}</li>
                ))}
              </ul>
            </>
          )}
          <details class="disclosure">
            <summary>Notes for updating the flavor catalog</summary>
            <p class="muted">
              Model {details.modelVersion || "unknown"}, ingredient list{" "}
              {details.catalogVersion || "unknown"}.
            </p>
            {details.diagnostics.length > 0 && (
              <ul>
                {details.diagnostics.map((diagnostic) => (
                  <li key={diagnostic}>{diagnostic}</li>
                ))}
              </ul>
            )}
          </details>
        </Section>
      )}
    </>
  );
}

function Delete({ view, action, ...bindings }: Tab<"delete">) {
  return (
    <Section
      id="delete-heading"
      class="card card--danger"
      title="Delete beverage"
      intro="This removes the beverage and everything recorded with it."
    >
      <p class="muted">{view.impact}</p>
      <ActionForm
        {...bindings}
        action={`${action}/delete`}
        fields={{ updatedAt: view.beverage.updatedAt }}
        label="Delete beverage"
        submitClass={danger}
      >
        <Confirmation name="confirmationName" value={view.name} />
        <Field label="Reason">
          <input name="reason" maxLength={255} />
        </Field>
      </ActionForm>
    </Section>
  );
}
