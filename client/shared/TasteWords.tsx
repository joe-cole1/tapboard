import type { ComponentChildren } from "preact";
import { useState } from "preact/hooks";
import type { CasualForm } from "../../src/shared/web/party.ts";
import { capitalize, WordChip } from "./TasteBars.tsx";

const MAX_WORDS = 3;

/** The flavor words to pick, with the likely ones first. */
export function TasteWords({
  form,
  picked,
  isNone,
  onChange,
  children,
}: {
  readonly form: Pick<CasualForm, "suggestions" | "extra" | "tinted" | "picks" | "none">;
  readonly picked: readonly string[];
  readonly isNone: boolean;
  readonly onChange: (change: { words?: readonly string[]; none: boolean }) => void;
  /** What was refused about the words. */
  readonly children?: ComponentChildren;
}) {
  const [isOpen] = useState(() => form.extra.some((word) => picked.includes(word)));
  const [filter, setFilter] = useState("");
  const chip = (word: string) => {
    const isPicked = picked.includes(word);
    return (
      <WordChip
        key={word}
        name={"word_" + word}
        isPicked={isPicked}
        isSaved={form.picks.includes(word)}
        isHint={form.tinted.includes(word)}
        hidden={form.extra.includes(word) && !isPicked && !word.includes(filter)}
        onPick={() => {
          if (!isPicked && picked.length >= MAX_WORDS) return false;
          onChange({
            words: isPicked ? picked.filter((other) => other !== word) : [...picked, word],
            none: false,
          });
          return true;
        }}
      >
        {capitalize(word)}
      </WordChip>
    );
  };
  return (
    <fieldset class="fieldset taste-words" aria-describedby="taste-words-hint">
      <legend>Flavor words</legend>
      {children}
      <p class="muted" id="taste-words-hint" aria-live="polite">
        {picked.length < MAX_WORDS
          ? "Choose up to three."
          : "That’s three. Tap one again to remove it."}
      </p>
      <div class="cluster">
        {form.suggestions.map(chip)}
        <WordChip
          name="none"
          isPicked={isNone}
          isSaved={form.none}
          onPick={() => {
            onChange(isNone ? { none: false } : { none: true, words: [] });
            return true;
          }}
        >
          None of these
        </WordChip>
      </div>
      <details class="taste-more" open={isOpen}>
        <summary class="button button--secondary button--touch">More words</summary>
        <label class="field">
          Filter words
          <input
            type="search"
            onInput={(event) => setFilter(event.currentTarget.value.toLowerCase().trim())}
            onKeyDown={(event) => {
              if (event.key === "Enter") event.preventDefault();
            }}
          />
        </label>
        <div class="cluster">{form.extra.map(chip)}</div>
      </details>
    </fieldset>
  );
}
