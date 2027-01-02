import { Fragment, type ComponentChildren } from "preact";
import type { PublicRecipeProjection, PublicRecipeSheet } from "../../src/shared/story/types.ts";
import {
  recipeAmount,
  recipeMass,
  recipeNumber,
} from "../../src/shared/web/recipe-presentation.ts";
import { temperature, volume } from "../shared/components/TapCard.tsx";

export function Facts({
  items,
}: {
  readonly items: readonly (readonly [string, ComponentChildren])[];
}) {
  return (
    <dl>
      {items
        .filter(([, value]) => value !== null && value !== undefined)
        .map(([label, value]) => (
          <Fragment key={label}>
            <dt>{label}</dt>
            <dd>{value}</dd>
          </Fragment>
        ))}
    </dl>
  );
}

function Units({ format }: { readonly format: (unit: "metric" | "us") => string }) {
  return (
    <>
      <span data-unit="metric">{format("metric")}</span>
      <span data-unit="us">{format("us")}</span>
    </>
  );
}

function Volume({ liters }: { readonly liters: number }) {
  return <Units format={(unit) => volume(liters * 1000, unit)} />;
}

function Temperature({ c }: { readonly c: number }) {
  return <Units format={(unit) => temperature(c, unit)} />;
}

const ingredientGroups = [
  ["fermentables", "Fermentables"],
  ["hops", "Hops"],
  ["miscs", "Miscellaneous"],
  ["yeasts", "Yeast"],
  ["other", "Other ingredients"],
] as const;
const stepGroups = [
  ["mash", "Mash profile"],
  ["fermentation", "Fermentation profile"],
  ["otherSteps", "Other steps"],
] as const;
const stages: Readonly<Record<string, string>> = {
  boil: "Boil",
  dry_hop: "Dry hop",
  whirlpool: "Whirlpool",
  first_wort: "First wort",
  mash: "Mash",
};

function time(value: number, unit: "day" | "min" | null) {
  return (
    recipeNumber(value) +
    (unit === "day" ? (value === 1 ? " day" : " days") : unit === "min" ? " min" : "")
  );
}

function Section({
  title,
  detail,
  children,
}: {
  readonly title: string;
  readonly detail?: ComponentChildren;
  readonly children: ComponentChildren;
}) {
  return (
    <section class="recipe-sheet-section" aria-label={title}>
      <h4>
        {title}
        {detail}
      </h4>
      {children}
    </section>
  );
}

function Sheet({ sheet }: { readonly sheet: PublicRecipeSheet }) {
  const s = sheet.summary;
  const targets = [
    ["Original gravity", s.og?.toFixed(3)],
    ["Final gravity", s.fg?.toFixed(3)],
    ["ABV", s.abv === null ? null : recipeNumber(s.abv, 1) + "%"],
    ["Bitterness", s.ibu === null ? null : recipeNumber(s.ibu, 1) + " IBU"],
    ["Color", s.colorSrm === null ? null : recipeNumber(s.colorSrm, 1) + " SRM"],
    [
      "Carbonation",
      s.carbonationVolumes === null ? null : recipeNumber(s.carbonationVolumes, 1) + " CO₂ volumes",
    ],
  ] as const;
  const water = sheet.water;
  return (
    <div class="recipe-sheet-columns">
      <div class="recipe-sheet-column">
        <Section title="Recipe targets">
          {targets.some(([, value]) => value != null) ? (
            <Facts items={targets} />
          ) : (
            <p class="muted">Not recorded or unavailable.</p>
          )}
        </Section>
        {ingredientGroups.map(([key, label]) => {
          const rows = sheet.ingredients[key];
          if (key === "other" && !rows.length) return null;
          const total =
            key === "fermentables"
              ? sheet.totals.fermentablesGrams
              : key === "hops"
                ? sheet.totals.hopsGrams
                : null;
          return (
            <Section
              key={key}
              title={label}
              detail={
                total === null ? null : (
                  <>
                    {" "}
                    <span class="recipe-sheet-total">
                      (<Units format={(unit) => recipeMass(total, unit, key)} />)
                    </span>
                  </>
                )
              }
            >
              {rows.length ? (
                <ul class="recipe-sheet-ingredients">
                  {rows.map((row, index) => (
                    <li key={index}>
                      <div class="recipe-sheet-ingredient">
                        <span class="recipe-sheet-amount">
                          <Units format={(unit) => recipeAmount(row, unit, key)} />
                        </span>
                        <strong>{row.name}</strong>
                      </div>
                      <div class="recipe-sheet-detail">
                        {row.supplier && <span>{row.supplier}</span>}
                        {row.percent !== null && <span>{recipeNumber(row.percent, 1)}%</span>}
                        {row.colorLovibond !== null && (
                          <span>{recipeNumber(row.colorLovibond, 1)} °L</span>
                        )}
                        {row.alphaPercent !== null && (
                          <span>{recipeNumber(row.alphaPercent, 1)}% alpha</span>
                        )}
                        {row.stage && (
                          <span>
                            {Object.hasOwn(stages, row.stage) ? stages[row.stage] : row.stage}
                          </span>
                        )}
                        {row.time !== null && <span>{time(row.time, row.timeUnit)}</span>}
                        {row.temperatureC !== null && (
                          <span>
                            <Temperature c={row.temperatureC} />
                          </span>
                        )}
                      </div>
                      {row.note && <p class="recipe-sheet-row-note">{row.note}</p>}
                    </li>
                  ))}
                </ul>
              ) : (
                <p class="muted">Not recorded.</p>
              )}
            </Section>
          );
        })}
      </div>
      <div class="recipe-sheet-column">
        <Section title="Batch & boil">
          <Facts
            items={[
              ["Method", s.method],
              [
                "Batch size",
                s.batchSizeL === null ? "Not recorded" : <Volume liters={s.batchSizeL} />,
              ],
              [
                "Boil time",
                s.boilTimeMinutes === null
                  ? "Not recorded"
                  : recipeNumber(s.boilTimeMinutes) + " min",
              ],
            ]}
          />
        </Section>
        {stepGroups.map(([key, label]) => {
          const steps = sheet[key];
          if (key === "otherSteps" && !steps.length) return null;
          return (
            <Section key={key} title={label}>
              {steps.length ? (
                <ol class="recipe-sheet-steps">
                  {steps.map((step, index) => (
                    <li key={index}>
                      <strong>{step.name}</strong>
                      <div class="recipe-sheet-detail">
                        {step.temperatureC !== null && (
                          <span>
                            <Temperature c={step.temperatureC} />
                          </span>
                        )}
                        {step.time !== null && <span>{time(step.time, step.timeUnit)}</span>}
                      </div>
                      {step.note && <p class="recipe-sheet-row-note">{step.note}</p>}
                    </li>
                  ))}
                </ol>
              ) : (
                <p class="muted">Not recorded.</p>
              )}
            </Section>
          );
        })}
        <Section title="Water profile">
          {water.ions.length || water.sulfateChlorideRatio !== null || water.mashPh !== null ? (
            <Facts
              items={[
                ...water.ions.map(
                  (ion) => [ion.label, recipeNumber(ion.mgPerL, 1) + " mg/L"] as const,
                ),
                [
                  "SO₄/Cl ratio",
                  water.sulfateChlorideRatio === null
                    ? null
                    : recipeNumber(water.sulfateChlorideRatio),
                ],
                ["Target mash pH", water.mashPh === null ? null : recipeNumber(water.mashPh)],
              ]}
            />
          ) : (
            <p class="muted">Not recorded.</p>
          )}
        </Section>
        <Section title="Recorded measurements">
          {Object.values(sheet.measurements).some((value) => value !== null) ? (
            <Facts
              items={[
                ["Original gravity", sheet.measurements.og?.toFixed(3)],
                ["Final gravity", sheet.measurements.fg?.toFixed(3)],
                [
                  "Fermenter volume",
                  sheet.measurements.fermenterVolumeL === null ? null : (
                    <Volume liters={sheet.measurements.fermenterVolumeL} />
                  ),
                ],
              ]}
            />
          ) : (
            <p class="muted">Not recorded or unavailable.</p>
          )}
        </Section>
      </div>
    </div>
  );
}

export function Recipe({
  recipe,
  title,
  beverageStyle,
  color,
}: {
  readonly recipe: PublicRecipeProjection;
  readonly title: string;
  readonly beverageStyle: string | null;
  readonly color: number | null;
}) {
  return (
    <article class="recipe-sheet" data-recipe-sheet>
      <header class="recipe-sheet-header">
        <h3>{title}</h3>
        <p>
          {recipe.kind === "custom" ? "Custom recipe" : recipe.provenance?.label || "Source recipe"}
        </p>
        {recipe.status === "partial" && <p>Some recipe details are incomplete or unavailable.</p>}
        {recipe.status === "unavailable" && <p>Recipe details are unavailable.</p>}
        {beverageStyle && <p>{beverageStyle}</p>}
        {color !== null && <p>{recipeNumber(color)} SRM</p>}
      </header>
      {recipe.notes && <p>{recipe.notes}</p>}
      {recipe.sheet ? (
        <Sheet sheet={recipe.sheet} />
      ) : (
        <>
          {recipe.ingredients.length > 0 && (
            <>
              <h4>Ingredients</h4>
              <ul class="story-recipe-list">
                {recipe.ingredients.map((row, index) => (
                  <li key={index}>
                    {row.name}
                    {row.amount !== null && (
                      <>
                        {" "}
                        —{" "}
                        <Units
                          format={(unit) =>
                            recipeAmount({ ...row, grams: null }, unit, row.type || "")
                          }
                        />
                      </>
                    )}
                    {row.note && " (" + row.note + ")"}
                  </li>
                ))}
              </ul>
            </>
          )}
          {recipe.steps.length > 0 && (
            <>
              <h4>Steps</h4>
              <ol class="story-recipe-steps">
                {recipe.steps.map((step, index) => (
                  <li key={index}>
                    {step.name || step.text}
                    {step.temperatureC !== null && (
                      <>
                        {" "}
                        · <Temperature c={step.temperatureC} />
                      </>
                    )}
                    {step.timeMinutes !== null && " · " + step.timeMinutes + " min"}
                    {step.note && " — " + step.note}
                  </li>
                ))}
              </ol>
            </>
          )}
          {!recipe.ingredients.length && !recipe.steps.length && (
            <p class="muted">No recipe details are available.</p>
          )}
        </>
      )}
    </article>
  );
}
