import type { ComponentChildren } from "preact";
import { useEffect, useId, useRef, useState } from "preact/hooks";
import { useLocation } from "preact-iso";
import type {
  SavedTastingView,
  TasteBar,
  TasteFormView,
  TasteSetupView,
  TasteView,
} from "../../src/shared/web/admin-beverages.ts";
import { FlavorProfile } from "../shared/components/FlavorProfile.tsx";
import { StylePicker } from "./BeverageDetail.tsx";
import {
  ActionForm,
  AdminLink,
  Breadcrumb,
  Field,
  GroupError,
  primary,
  secondary,
  type FormBindings,
} from "./forms.tsx";
import { Copy, Section } from "./parts.tsx";

const capital = (word: string) => word[0]!.toUpperCase() + word.slice(1);

export function Taste({ view, ...bindings }: FormBindings & { view: TasteView }) {
  const parents = view.tap
    ? [{ label: "Taps", href: "/admin/taps" }, view.parent]
    : [{ label: "Beverages", href: "/admin/beverages" }, view.parent];
  return (
    <>
      <Breadcrumb title="Tasting" parents={parents} />
      <div class="taste-sheet">
        <header class="page-header">
          <h1>Taste {view.name}</h1>
        </header>
        {view.step === "setup" ? (
          <Setup view={view} {...bindings} />
        ) : (
          <TasteForm view={view} {...bindings} />
        )}
      </div>
    </>
  );
}

const flag = (on: boolean) => (on ? "1" : "0");

function Setup({ view, ...bindings }: FormBindings & { view: TasteSetupView }) {
  const { route } = useLocation();
  const { matched, path } = view;
  const [recipe, setRecipe] = useState(view.showRecipe);
  const [style, setStyle] = useState(view.showStyle);
  const [isPublic, setIsPublic] = useState(view.isPublic);
  const [structured, setStructured] = useState(false);
  return (
    <>
      <form
        class="form taste-setup"
        method="get"
        action={`${path}/taste`}
        onSubmit={(event) => {
          event.preventDefault();
          const query = new URLSearchParams({
            ...(view.tap ? { tap: String(view.tap) } : {}),
            start: "1",
            ...(recipe ? { recipe: "1" } : {}),
            ...(style ? { style: "1" } : {}),
            public: flag(isPublic),
          });
          if (!structured) {
            route(`${path}/taste?${query.toString()}`);
            return;
          }
          // BJCP scoring has pages of its own.
          query.set("structured", "1");
          location.assign(`${path}/taste?${query.toString()}`);
        }}
      >
        {view.beer && (
          <>
            <Switch checked={recipe} onChange={setRecipe}>
              Show engine predictions
            </Switch>
            <Switch
              checked={style}
              onChange={setStyle}
              disabled={!matched}
              help={
                matched
                  ? `${matched.name} (BJCP ${matched.code})`
                  : "Set a BJCP style below to use style guidance."
              }
            >
              Show BJCP style
            </Switch>
          </>
        )}
        <Switch
          checked={isPublic}
          onChange={setIsPublic}
          help="Updates the guest Story when this drink is on tap."
        >
          Public tasting
        </Switch>
        <Switch checked={structured} onChange={setStructured}>
          BJCP Scoring
        </Switch>
        <button type="submit" class={primary}>
          Start tasting
        </button>
      </form>
      {view.styleChoice && (
        <>
          <StylePicker
            {...bindings}
            choice={view.styleChoice}
            action={`/api${path}/actions`}
            fields={{
              updatedAt: view.updatedAt,
              returnTo: "taste",
              ...(view.tap ? { tap: String(view.tap) } : {}),
              showRecipe: flag(recipe),
              ...(matched ? { showStyle: flag(style) } : {}),
              public: flag(isPublic),
            }}
          />
          <p class="muted">
            Public style name:{" "}
            <a class="text-link" href={view.styleHref}>
              {view.styleName ? "Edit beverage style" : "Set beverage style"}
            </a>
          </p>
        </>
      )}
    </>
  );
}

function Switch({
  checked,
  onChange,
  disabled = false,
  help,
  children,
}: {
  checked: boolean;
  onChange: (checked: boolean) => void;
  disabled?: boolean;
  help?: string;
  children: ComponentChildren;
}) {
  const id = useId();
  return (
    <label class="switch switch--touch">
      <input
        class="switch__control"
        type="checkbox"
        role="switch"
        checked={checked}
        disabled={disabled}
        aria-labelledby={`${id}-label`}
        aria-describedby={help && `${id}-help`}
        onChange={(event) => onChange(event.currentTarget.checked)}
      />
      <span>
        <span id={`${id}-label`}>{children}</span> {help && <small id={`${id}-help`}>{help}</small>}
      </span>
    </label>
  );
}

/** Whether the page is narrow enough that long reasons start folded. */
function useNarrow(): boolean {
  const [query] = useState(() => matchMedia("(max-width: 59.99rem)"));
  const [narrow, setNarrow] = useState(query.matches);
  useEffect(() => {
    const change = () => setNarrow(query.matches);
    query.addEventListener("change", change);
    return () => query.removeEventListener("change", change);
  }, [query]);
  return narrow;
}

function TasteForm({ view, ...bindings }: FormBindings & { view: TasteFormView }) {
  const { editing, hidden, path } = view;
  const form = useRef<HTMLDivElement>(null);
  const [styleCode, setStyleCode] = useState(view.showStyle ? (view.style?.code ?? "") : "");
  const style = styleCode === "" ? null : view.style;
  const isFolded = useNarrow() && view.fold;
  const facts = [
    style ? `${style.name} (BJCP ${style.code})` : view.styleName,
    view.facts.abv === null ? null : `${view.facts.abv}%`,
    view.facts.ibu === null ? null : `${view.facts.ibu} IBU`,
  ]
    .filter(Boolean)
    .join(" · ");
  // A draft from before a lock comes back in the form's own fields.
  useEffect(() => {
    setStyleCode(form.current!.querySelector<HTMLInputElement>('input[name="style"]')!.value);
  }, []);
  return (
    <div ref={form}>
      <div class="taste-intro">
        {(!hidden || style) && (
          <p>
            {facts && `${facts} · `}
            <a class="text-link" href={view.styleHref}>
              {view.styleName ? "Change style" : "Set the style"}
            </a>
          </p>
        )}
        {style?.summary && <p class="muted">{style.summary}</p>}
        {view.previous && <p class="muted">Last tasted {view.previous}.</p>}
        {(view.showRecipe || style) && (
          <ul class="taste-legend" aria-label="What the bars show">
            <li class="taste-legend__item">
              <span class="taste-key taste-brick--chosen" aria-hidden="true" /> You
            </li>
            {view.showRecipe && (
              <li class="taste-legend__item">
                <span class="taste-key taste-chip--recipe" aria-hidden="true">
                  <span class="taste-dot" />
                </span>{" "}
                Recipe
              </li>
            )}
            {style && (
              <li class="taste-legend__item">
                <span class="taste-range-key" aria-hidden="true" /> Usual for the style
              </li>
            )}
          </ul>
        )}
        <p>
          {editing
            ? "Only what you change is updated."
            : hidden
              ? "Anything you don’t answer is skipped in your tasting."
              : view.previous
                ? "What you see is what gets saved. Tap only what has changed."
                : view.beer
                  ? "What you see is what gets saved. Leave a bar alone if you agree with the recipe."
                  : "Choose the values you taste."}
        </p>
        {!editing && (
          <p class="muted">
            {view.isPublic
              ? `Saving updates the guest Story wherever this drink is on tap and Flavor is visible.${
                  view.beer ? " Guests can still see recipe estimates for bars you skip." : ""
                }`
              : "This tasting is private to Admin."}{" "}
            <a class="text-link" href={view.restartHref}>
              Start over
            </a>
          </p>
        )}
      </div>
      <ActionForm
        {...bindings}
        class="form taste-form"
        action={`/api${path}/${editing ? `tastings/${editing}/actions/save` : "actions/tastings"}`}
        label="Save tasting"
        fields={{ ...view.fields }}
        after={
          editing &&
          view.style && (
            <button
              type="button"
              class={secondary}
              onClick={() => setStyleCode(style ? "" : view.style!.code)}
            >
              {style ? "Hide BJCP style" : "Show BJCP style"}
            </button>
          )
        }
        conflictHelp={
          <section class="card stack" aria-labelledby="taste-conflict-heading">
            <h2 id="taste-conflict-heading">This draft was not saved</h2>
            <p>Keep this page open while you reopen Flavor or start a fresh tasting.</p>
            <div class="cluster">
              <Copy
                label="Copy note"
                text="Copy note"
                value={() =>
                  form.current!.querySelector<HTMLTextAreaElement>('textarea[name="note"]')!.value
                }
              />
              <a
                class={secondary}
                href={`${path}/taste${view.tap ? `?tap=${view.tap}` : ""}`}
                target="_blank"
                rel="noopener"
              >
                Start a tasting (new tab)
              </a>
              <a class={secondary} href={`${path}/flavor`} target="_blank" rel="noopener">
                Open Flavor (new tab)
              </a>
            </div>
          </section>
        }
      >
        <input
          type="text"
          name="style"
          aria-label="BJCP style"
          defaultValue={view.showStyle ? (view.style?.code ?? "") : ""}
          value={styleCode}
          hidden
        />
        <GroupError name="answers" />
        {view.bars.map((bar) => (
          <Bar key={bar.key} bar={bar} hasStyle={style !== null} isFolded={isFolded} />
        ))}
        <Words view={view} styleWords={style?.words ?? []} />
        <section class="taste-private">
          <h2>Just for you</h2>
          <p class="muted">Guests never see this part.</p>
          {view.showGreen && (
            <label class="choice">
              <input type="checkbox" name="green" value="1" defaultChecked={view.green} />
              Still tastes green, or burns the throat
            </label>
          )}
          <Field label="Note">
            <textarea name="note" rows={3} maxLength={2000} defaultValue={view.note ?? ""} />
          </Field>
        </section>
      </ActionForm>
      {style && (
        <p class="muted taste-credit">
          Style reference <a href={style.source}>BJCP 2021 Beer Style Guidelines</a>.
        </p>
      )}
    </div>
  );
}

function Bar({ bar, hasStyle, isFolded }: { bar: TasteBar; hasStyle: boolean; isFolded: boolean }) {
  const { shown, stops } = bar;
  const style = hasStyle ? bar.style : null;
  const field = useRef<HTMLFieldSetElement>(null);
  const [isAnswered, setIsAnswered] = useState(bar.selected !== null);
  const picked = () => field.current!.querySelector<HTMLInputElement>("input:checked");
  // A draft from before a lock comes back without an event.
  useEffect(() => setIsAnswered(picked() !== null), []);
  const styleReason = style?.sentence && (
    <div class="taste-reason">
      <span class="muted">Style</span>
      <span>{style.sentence}</span>
    </div>
  );
  return (
    <fieldset ref={field} class="taste-axis" onInput={() => setIsAnswered(picked() !== null)}>
      <legend class="sr-only">{bar.label}</legend>
      <div class="taste-line">
        <strong aria-hidden="true">{bar.label}</strong>
        <span class="taste-default muted">
          {(bar.skipped || shown === null) && "Not answered"}
          {shown !== null && `${bar.skipped ? " · " : ""}${stops[shown]} (recipe)`}
        </span>
        {stops.map((stop) => (
          <b class="taste-value" key={stop}>
            {stop}
          </b>
        ))}
        <button
          type="button"
          class={secondary}
          hidden={!isAnswered}
          onClick={() => {
            const answer = picked();
            if (!answer) return;
            answer.checked = false;
            answer.focus();
            answer.dispatchEvent(new Event("input", { bubbles: true }));
          }}
        >
          Clear<span class="sr-only"> {bar.label}</span>
        </button>
      </div>
      <div class="taste-steps">
        {stops.map((stop, index) => (
          <label class="taste-choice" key={stop}>
            <input
              type="radio"
              name={bar.key}
              value={String(index)}
              defaultChecked={bar.selected === index}
            />
            <span class="sr-only">
              {stop}
              {shown === index && " (recipe)"}
            </span>
            <span class="taste-brick">{shown === index && <span class="taste-dot" />}</span>
          </label>
        ))}
      </div>
      {style && (
        <div class="taste-steps taste-range" aria-hidden="true">
          {stops.map((stop, index) => (
            <span
              key={stop}
              class={
                index < style.first || index > style.last
                  ? undefined
                  : index < style.last
                    ? "taste-range__segment taste-range__segment--join"
                    : "taste-range__segment"
              }
            />
          ))}
        </div>
      )}
      <div class="taste-line muted">
        <small>{stops[0]}</small>
        <small>{stops[4]}</small>
      </div>
      {style && <p class="muted taste-range__text">Usual for the style: {style.label}</p>}
      {bar.reason ? (
        <details
          class={isFolded ? "disclosure taste-why taste-why--fold" : "disclosure taste-why"}
          open={!isFolded}
        >
          <summary>
            Why the recipe {shown === null ? "can’t say" : `says ${stops[shown]!.toLowerCase()}`}
          </summary>
          <div class="taste-reason">
            <span class="muted">Recipe</span>
            <span>{bar.reason}</span>
          </div>
          {styleReason}
        </details>
      ) : (
        styleReason
      )}
    </fieldset>
  );
}

const MAX_WORDS = 3;

/** The flavor words, numbered in the order they were picked. */
function Words({ view, styleWords }: { view: TasteFormView; styleWords: readonly string[] }) {
  const field = useRef<HTMLFieldSetElement>(null);
  const [picked, setPicked] = useState<readonly string[]>(view.picks);
  const [isNone, setIsNone] = useState(view.none);
  const [filter, setFilter] = useState("");
  const offered = [...new Set([...view.suggestions, ...styleWords, ...view.moreSuggestions])];
  const more = view.vocabulary.filter((word) => !offered.includes(word));
  // A draft from before a lock comes back in the fields: their order, and which are ticked.
  useEffect(() => {
    const read = (selector: string) =>
      Array.from(field.current!.querySelectorAll<HTMLInputElement>(selector));
    const ticked = read('input[name^="word_"]:checked').map(({ name }) => name.slice(5));
    const order = read('input[name="order"]')[0]!.value.split(",");
    setPicked([...new Set([...order.filter((word) => ticked.includes(word)), ...ticked])]);
    setIsNone(read('input[name="none"]')[0]!.checked);
  }, []);
  function pick(event: Event) {
    const input = event.target as HTMLInputElement;
    if (input.name === "none") {
      setIsNone(input.checked);
      if (input.checked) setPicked([]);
      return;
    }
    if (!input.name.startsWith("word_")) return;
    const word = input.name.slice(5);
    if (!input.checked) setPicked(picked.filter((other) => other !== word));
    else if (picked.length >= MAX_WORDS) input.checked = false;
    else {
      setPicked([...picked, word]);
      setIsNone(false);
    }
  }
  const chips = (words: readonly string[], isFiltered = false) =>
    words.map((word) => {
      const rank = picked.indexOf(word);
      const isRecipe = view.tinted.includes(word);
      const isStyle = styleWords.includes(word);
      return (
        <label
          key={word}
          class={isRecipe ? "taste-chip taste-chip--recipe" : "taste-chip"}
          hidden={isFiltered && rank < 0 && !word.includes(filter.toLowerCase().trim())}
        >
          <input
            type="checkbox"
            name={`word_${word}`}
            value="1"
            defaultChecked={view.picks.includes(word)}
            checked={rank >= 0}
          />
          <b>{rank >= 0 ? rank + 1 : ""}</b>
          <span class={isStyle ? "taste-chip__style" : undefined}>{capital(word)}</span>
          {isRecipe && (
            <>
              <span class="taste-dot" aria-hidden="true" />
              <span class="sr-only"> (recipe suggestion)</span>
            </>
          )}
          {isStyle && <span class="sr-only"> (usual for the style)</span>}
        </label>
      );
    });
  return (
    <fieldset
      ref={field}
      class="fieldset taste-words"
      aria-describedby="taste-word-hint taste-word-error"
      onInput={pick}
    >
      <legend>Flavor words</legend>
      <GroupError name="words" id="taste-word-error" />
      <p id="taste-word-hint" class="muted" aria-live="polite">
        {picked.length === MAX_WORDS
          ? "That’s three. Tap one again to remove it."
          : `Pick up to three, strongest first.${
              picked.length === 0 && !isNone && !view.hidden && view.top.length > 0 && !view.editing
                ? ` Leave them alone to keep the recipe’s: ${view.top.join(", ")}.`
                : ""
            }`}
      </p>
      {styleWords.length > 0 && <p class="muted">Underlined words are usual for the style.</p>}
      <input
        type="text"
        name="order"
        aria-label="Order of the words"
        defaultValue={view.picks.join(",")}
        value={picked.join(",")}
        hidden
      />
      <div class="cluster">
        {chips(offered)}
        <label class="taste-chip">
          <input
            type="checkbox"
            name="none"
            value="1"
            defaultChecked={view.none}
            checked={isNone}
          />
          <span class="taste-chip__check" aria-hidden="true">
            ✓
          </span>
          None of these
        </label>
      </div>
      <details class="taste-more" open={more.some((word) => view.picks.includes(word))}>
        <summary class="button button--secondary button--small button--touch">More words</summary>
        <Field label="Filter words">
          <input
            type="search"
            onInput={(event) => setFilter(event.currentTarget.value)}
            onKeyDown={(event) => {
              if (event.key === "Enter") event.preventDefault();
            }}
          />
        </Field>
        <div class="cluster">{chips(more, true)}</div>
      </details>
      {view.showRecipe && (
        <div class="taste-reason">
          <span class="muted">Recipe</span>
          <span>{view.reasons.join(" ") || "The recipe can’t say."}</span>
        </div>
      )}
    </fieldset>
  );
}

export function SavedTasting({ view }: { view: SavedTastingView }) {
  return (
    <>
      <Breadcrumb
        title="Tasting"
        parents={[{ label: "Beverages", href: "/admin/beverages" }, view.parent]}
      />
      <div class="taste-sheet">
        <header class="page-header">
          <h1>{view.name}</h1>
        </header>
        {view.notice && <p>{view.notice}</p>}
        <Section id="saved-preview-heading" title={view.previewTitle}>
          <div class="card">
            {view.profile ? (
              <FlavorProfile profile={view.profile} summary={view.summary} headingLevel={3} />
            ) : (
              <p class="muted">Nothing to show yet.</p>
            )}
          </div>
        </Section>
        <div class="cluster">
          <a class={secondary} href={view.editHref}>
            Change this tasting
          </a>
          <AdminLink class={secondary} href={view.parent.href}>
            Back to {view.parent.label}
          </AdminLink>
        </div>
      </div>
    </>
  );
}
