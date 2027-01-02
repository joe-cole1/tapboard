import type { ComponentChildren } from "preact";
import type { JudgingFormat } from "../../src/shared/judging/catalog.ts";
import type { Statistics } from "../../src/shared/judging/types.ts";
import type { GuestJudgingResult, ScoreCategory } from "../../src/shared/web/party.ts";
import { capitalize } from "./TasteBars.tsx";

const GUIDELINES: Readonly<
  Record<JudgingFormat, { readonly name: string; readonly year: number }>
> = {
  beer: { name: "Beer", year: 2021 },
  mead: { name: "Mead", year: 2026 },
  cider: { name: "Cider", year: 2025 },
};

/** The BJCP's credit for its guidelines. Tastings only know the beer styles. */
export function Credit({
  format = "beer",
  source,
}: {
  readonly format?: JudgingFormat | undefined;
  readonly source?: string | undefined;
}) {
  const { name, year } = GUIDELINES[format];
  const guidelines = "https://www.bjcp.org/bjcp-style-guidelines/";
  return (
    <footer class="party-credit">
      <p class="muted taste-credit">
        Style reference{" "}
        <a href={source ?? guidelines}>
          BJCP {year} {name} Style Guidelines
        </a>
        .
      </p>
      <p class="muted taste-credit">
        Used with permission. Copyright {year}, Beer Judge Certification Program, Inc. Current
        guidelines are available at <a href={guidelines}>bjcp.org</a>.
      </p>
    </footer>
  );
}

/** What the published scoresheets add up to. */
export function JudgingResult({
  result,
  categories,
  children,
}: {
  readonly result: GuestJudgingResult;
  readonly categories?: readonly ScoreCategory[] | null | undefined;
  /** What only a host sees, as more rows after the average. */
  readonly children?: ComponentChildren;
}) {
  return (
    <section class="card party-section" aria-label="Judging result">
      <p>
        <strong>
          {result.headline} / 50 · {result.classification}
        </strong>
      </p>
      <p>
        {result.count} accepted {result.count === 1 ? "sheet" : "sheets"}
      </p>
      {result.wideSpread && <p>Judges’ scores differ by more than seven points.</p>}
      <dl class="key-value-list">
        {result.consensus !== null && (
          <div>
            <dt>Agreed consensus</dt>
            <dd>{result.consensus}</dd>
          </div>
        )}
        <div>
          <dt>Arithmetic average</dt>
          <dd>{result.average.toFixed(2)}</dd>
        </div>
        {children}
        {Object.entries(result.categories).map(([key, value]) => {
          const category = categories?.find((category) => category.key === key);
          return (
            <div key={key}>
              <dt>
                {category?.label ?? (key === "overall" ? "Overall Impression" : capitalize(key))}
              </dt>
              <dd>
                {value.toFixed(2)}
                {category && ` / ${category.max}`}
              </dd>
            </div>
          );
        })}
      </dl>
    </section>
  );
}

/** The rows that only a host sees. */
export function Spread({
  result,
}: {
  readonly result: Pick<Statistics, "median" | "minimum" | "maximum">;
}) {
  return (
    <>
      <div>
        <dt>Median</dt>
        <dd>{result.median}</dd>
      </div>
      <div>
        <dt>Range</dt>
        <dd>
          {result.minimum}–{result.maximum}
        </dd>
      </div>
    </>
  );
}
