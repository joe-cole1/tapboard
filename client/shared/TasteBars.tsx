import type { ComponentChildren } from "preact";
import type { Glass as GlassView, PartyComparison } from "../../src/shared/web/party.ts";
import { VesselSvg } from "./components/VesselSvg.tsx";

interface Bar {
  readonly label: string;
  readonly stops: readonly string[];
  readonly style?:
    { readonly first: number; readonly last: number; readonly label: string } | null | undefined;
}

export function capitalize(word: string) {
  return (word[0]?.toUpperCase() ?? "") + word.slice(1);
}

/** A drink's glass, beside its name. */
export function Glass({ glass }: { readonly glass: GlassView }) {
  return (
    <span class="beer-glass" aria-hidden="true">
      <VesselSvg graphic={glass.graphic} color={glass.color} label="" fillPercent={100} />
    </span>
  );
}

function Top({ bar, children }: { readonly bar: Bar; readonly children: ComponentChildren }) {
  return (
    <div class="taste-line">
      <strong aria-hidden="true">{bar.label}</strong>
      {children}
    </div>
  );
}

/** What is usual for the style, and what both ends of a bar mean. */
function Ends({ bar }: { readonly bar: Bar }) {
  const { stops, style } = bar;
  return (
    <>
      {style && (
        <div class="taste-steps taste-range" aria-hidden="true">
          {stops.map((stop, index) => (
            <span
              key={stop}
              data-usual={index >= style.first && index <= style.last}
              data-joined={index >= style.first && index < style.last}
            />
          ))}
        </div>
      )}
      <div class="taste-line taste-ends muted" aria-hidden="true">
        <span>{stops[0]}</span>
        <span>{stops.at(-1)}</span>
      </div>
      {style && <span class="sr-only">Usual for the style: {style.label}</span>}
    </>
  );
}

/** A bar to answer. Choosing the chosen step again clears it. */
export function TasteBar({
  bar,
  name,
  choice,
  hint,
  saved,
  unanswered = "Tap a step",
  onChoose,
}: {
  readonly bar: Bar;
  readonly name: string;
  readonly choice: number | null;
  /** The step that the recipe says. */
  readonly hint?: number | null | undefined;
  /** The step that the page opened with, for a form that compares against it. */
  readonly saved?: number | undefined;
  /** What the bar says without an answer. */
  readonly unanswered?: string | undefined;
  readonly onChoose: (choice: number | null) => void;
}) {
  return (
    <fieldset class="taste-axis">
      <legend class="sr-only">{bar.label}</legend>
      <Top bar={bar}>
        {choice === null ? (
          <span class="muted">{unanswered}</span>
        ) : (
          <b class="taste-value">{bar.stops[choice]}</b>
        )}
      </Top>
      <div class="taste-steps">
        {bar.stops.map((stop, index) => (
          <label class="taste-step" key={stop} data-hint={hint === index}>
            <input
              type="radio"
              name={name}
              value={index}
              defaultChecked={saved === index}
              checked={choice === index}
              // A chosen step gives no change event.
              onClick={() => onChoose(choice === index ? null : index)}
              // The space bar doesn't click a chosen one. Held down, it must not choose it again.
              onKeyDown={(event) => {
                if (event.key !== " " || (choice !== index && !event.repeat)) return;
                event.preventDefault();
                if (!event.repeat) onChoose(null);
              }}
            />
            <span class="sr-only">
              {stop}
              {hint === index && " (recipe hint)"}
            </span>
          </label>
        ))}
      </div>
      <Ends bar={bar} />
    </fieldset>
  );
}

/** A bar to read: a guest's own step, and where the group is. */
export function ResultBar({
  bar,
  own,
  group,
  children,
}: {
  readonly bar: Bar;
  readonly own?: number | undefined;
  /** From 0 to 4. */
  readonly group?: number | undefined;
  /** What the bar says, in words. */
  readonly children: ComponentChildren;
}) {
  return (
    <div class="taste-axis">
      <Top bar={bar}>
        <span>
          <span class="sr-only">{bar.label}: </span>
          {children}
        </span>
      </Top>
      <div class="taste-steps taste-steps--slim" aria-hidden="true">
        {bar.stops.map((stop, index) => (
          <span class="taste-step" key={stop} data-own={own === index} />
        ))}
        {group !== undefined && (
          <span class="taste-mark" style={{ insetInlineStart: `${(group + 0.5) * 20}%` }} />
        )}
      </div>
      <Ends bar={bar} />
    </div>
  );
}

/** Where the group is on a bar: the saved step, or the average so far. */
export function groupStop(
  result: NonNullable<PartyComparison["bars"][number]["result"]>,
): number | undefined {
  return result.average ?? result.stops[0];
}

/** What the marks on the bars mean. */
export function TasteKey({
  hasOwn,
  group,
  hasHint,
  usual,
}: {
  readonly hasOwn?: boolean | undefined;
  /** What the group's marker stands for. */
  readonly group?: string | false | undefined;
  readonly hasHint?: boolean | undefined;
  /** The style whose range the bars show. */
  readonly usual?: string | undefined;
}) {
  const marks = [
    hasOwn && (["own", "You"] as const),
    group && (["group", group] as const),
    hasHint && (["hint", "Recipe hint"] as const),
    usual && (["range", `Usual for ${usual}`] as const),
  ].filter((mark) => !!mark);
  return marks.length === 0 ? null : (
    <ul class="taste-legend" aria-label="What the bars show">
      {marks.map(([kind, text]) => (
        <li key={kind}>
          <span class="taste-key" data-mark={kind} aria-hidden="true" /> {text}
        </li>
      ))}
    </ul>
  );
}

/** A flavor word to pick. */
export function WordChip({
  name,
  isPicked,
  isSaved,
  isHint,
  hidden,
  onPick,
  children,
}: {
  readonly name: string;
  readonly isPicked: boolean;
  /** Picked when the page opened. */
  readonly isSaved?: boolean;
  readonly isHint?: boolean;
  readonly hidden?: boolean;
  /** Returns false if the word can't be picked. */
  readonly onPick: () => boolean;
  readonly children: ComponentChildren;
}) {
  return (
    <label class={isHint ? "taste-chip taste-chip--recipe" : "taste-chip"} hidden={hidden}>
      <input
        type="checkbox"
        name={name}
        value="1"
        defaultChecked={isSaved}
        checked={isPicked}
        onClick={(event) => {
          if (!onPick()) event.preventDefault();
        }}
      />
      <span class="taste-chip__check" aria-hidden="true">
        ✓
      </span>
      <span>{children}</span>
      {isHint && (
        <>
          <span class="taste-dot" aria-hidden="true" />
          <span class="sr-only"> (recipe hint)</span>
        </>
      )}
    </label>
  );
}
