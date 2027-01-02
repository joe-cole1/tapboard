import type { ComponentChildren } from "preact";
import type { JudgingFormat } from "../../src/shared/judging/catalog.ts";
import type { Statistics } from "../../src/shared/judging/types.ts";
import type {
  GuestJudgingResult,
  PartyComparison,
  ScoreCategory,
} from "../../src/shared/web/party.ts";

export function capitalize(word: string) {
  return (word[0]?.toUpperCase() ?? "") + word.slice(1);
}

export function StyleRange({
  bar,
}: {
  readonly bar: {
    readonly stops: readonly string[];
    readonly style?: { readonly first: number; readonly last: number } | undefined;
  };
}) {
  const range = bar.style;
  if (!range) return null;
  return (
    <div class="taste-steps taste-range" aria-hidden="true">
      {bar.stops.map((stop, index) => (
        <span
          key={stop}
          class={
            index < range.first || index > range.last
              ? ""
              : index < range.last
                ? "taste-range__segment taste-range__segment--join"
                : "taste-range__segment"
          }
        />
      ))}
    </div>
  );
}

function Words({
  title,
  words,
}: {
  readonly title: string;
  readonly words: readonly string[] | null | undefined;
}) {
  if (!words) return null;
  return (
    <div>
      <h3 class="flavor-profile__title">{title}</h3>
      {words.length ? (
        <ul class="flavor-notes">
          {words.map((word) => (
            <li key={word}>{capitalize(word)}</li>
          ))}
        </ul>
      ) : (
        <p>None of these</p>
      )}
    </div>
  );
}

/** One guest's answers beside the group's, or the group's alone. */
export function Comparison({
  bars,
  group,
  words,
  approved,
  title,
}: PartyComparison & { readonly title: string }) {
  const groupLabel = approved ? "Party result" : "Group median";
  return (
    <section class="card party-card party-comparison" aria-labelledby="party-comparison-title">
      <h2 id="party-comparison-title" class="flavor-profile__title">
        {title}
      </h2>
      {group && !approved && <p class="muted">Provisional group results</p>}
      {bars.length > 0 && (
        <ul class="taste-legend" aria-label="What the bars show">
          {bars.some((bar) => bar.choice !== undefined) && (
            <li class="taste-legend__item">
              <span class="taste-key taste-brick--chosen" aria-hidden="true" /> Your choice
            </li>
          )}
          {bars.some((bar) => bar.result) && (
            <li class="taste-legend__item">
              <span class="taste-key party-group-marker" aria-hidden="true" /> {groupLabel}
            </li>
          )}
          {bars.some((bar) => bar.style) && (
            <li class="taste-legend__item">
              <span class="taste-range-key" aria-hidden="true" /> Usual for the style
            </li>
          )}
        </ul>
      )}
      {bars.map((bar) => (
        <section class="flavor-result" key={bar.label}>
          <div class="taste-line">
            <h3>{bar.label}</h3>
            {bar.result && <span class="muted">{bar.result.count} answers</span>}
          </div>
          <div class="taste-steps" aria-hidden="true">
            {bar.stops.map((stop, index) => (
              <span
                key={stop}
                class="taste-brick"
                data-own-stop={index === bar.choice}
                data-group-stop={bar.result?.stops.some((value) => value === index) ?? false}
              />
            ))}
          </div>
          <StyleRange bar={bar} />
          <div class="taste-line muted">
            <small>{bar.stops[0]}</small>
            <small>{bar.stops.at(-1)}</small>
          </div>
          <ul class="party-bar-values">
            {bar.choice !== undefined && (
              <li>
                <strong>Your choice</strong> · {bar.stops[bar.choice]}
              </li>
            )}
            {bar.result && (
              <li>
                <strong>{groupLabel}</strong> ·{" "}
                {bar.result.stops.map((stop) => bar.stops[stop]).join(" or ")}
              </li>
            )}
            {bar.style && (
              <li>
                <strong>Usual for the style</strong> · {bar.style.label}
              </li>
            )}
          </ul>
          {bar.result?.spread && (
            <details class="disclosure">
              <summary>Show {bar.label} spread</summary>
              <ul class="party-spread">
                {bar.result.spread.map((count, index) =>
                  count ? (
                    <li key={index}>
                      {count} of {bar.result?.count} said {bar.stops[index]}
                    </li>
                  ) : null,
                )}
              </ul>
            </details>
          )}
        </section>
      ))}
      <Words title="Your flavor words" words={words} />
      <Words title="Group flavor words" words={group?.words} />
    </section>
  );
}

const GUIDELINES: Readonly<
  Record<JudgingFormat, { readonly name: string; readonly year: number }>
> = {
  beer: { name: "Beer", year: 2021 },
  mead: { name: "Mead", year: 2026 },
  cider: { name: "Cider", year: 2025 },
};

/** The BJCP's credit for its guidelines. Casual parties only know the beer styles. */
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
