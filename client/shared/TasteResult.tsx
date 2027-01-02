import type { ComponentChildren } from "preact";
import type { PartyComparison, StyleCredit } from "../../src/shared/web/party.ts";
import { capitalize, groupStop, ResultBar, TasteKey } from "./TasteBars.tsx";

/** A guest's own answer beside the group's. */
export function TasteResult({
  comparison: { bars, words, group, approved },
  usual,
  hasOwn = true,
  children,
}: {
  readonly comparison: PartyComparison;
  /** The style whose usual range the bars show. */
  readonly usual?: StyleCredit | null | undefined;
  /** False for a screen that shows the group only. */
  readonly hasOwn?: boolean;
  /** What the guest can do next. */
  readonly children?: ComponentChildren;
}) {
  const groupName = approved ? "Group result" : "Group average";
  const shown = bars.filter((bar) => bar.choice !== undefined || bar.result);
  return (
    <>
      <TasteKey hasOwn={hasOwn} group={!!group && groupName} usual={usual?.name} />
      <div class="taste-bars">
        {shown.map((bar) => {
          const at = bar.result && groupStop(bar.result);
          return (
            <ResultBar key={bar.label} bar={bar} own={bar.choice} group={at}>
              {!hasOwn ? (
                at !== undefined && <b class="taste-value">{bar.stops[Math.round(at)]}</b>
              ) : bar.choice === undefined ? (
                <span class="muted">You skipped this</span>
              ) : (
                <>
                  <span class="muted">You:</span> {bar.stops[bar.choice]}
                </>
              )}
              {hasOwn && at !== undefined && (
                <span class="sr-only">
                  . {groupName}: {bar.stops[Math.round(at)]}
                </span>
              )}
            </ResultBar>
          );
        })}
      </div>
      {words && (
        <WordList title="Your words" words={words.map((word) => ({ word, count: undefined }))} />
      )}
      {group?.words && <WordList title="The group tastes" words={group.words} />}
      {children}
      {approved && (
        <AllAnswers
          bars={bars.flatMap(({ label, stops, result }) =>
            result?.spread ? [{ label, stops, counts: result.spread }] : [],
          )}
        />
      )}
    </>
  );
}

export function WordList({
  title,
  words,
}: {
  readonly title: string;
  readonly words: readonly { readonly word: string; readonly count?: number | undefined }[];
}) {
  return (
    <section>
      <h2 class="taste-title">{title}</h2>
      {words.length === 0 ? (
        <p class="muted">None of the words fit.</p>
      ) : (
        <ul class="flavor-notes">
          {words.map(({ word, count }) => (
            <li key={word}>
              {capitalize(word)}
              {count !== undefined && ` · ${count}`}
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}

/** How many guests chose each step. */
export function AllAnswers({
  bars,
}: {
  readonly bars: readonly {
    readonly label: string;
    readonly stops: readonly string[];
    readonly counts: readonly number[];
  }[];
}) {
  if (bars.length === 0) return null;
  return (
    <details class="disclosure">
      <summary>All answers of the group</summary>
      <ul class="party-spread">
        {bars.map(({ label, stops, counts }) => (
          <li key={label}>
            {label}:{" "}
            {counts
              .flatMap((count, index) => (count ? [`${count} ${stops[index]}`] : []))
              .join(", ")}
          </li>
        ))}
      </ul>
    </details>
  );
}
