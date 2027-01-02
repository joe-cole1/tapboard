import { useEffect, useLayoutEffect, useRef, useState } from "preact/hooks";
import type { SavedTastingView, TasteView } from "../../src/shared/web/admin-beverages.ts";
import { FlavorProfile } from "../shared/components/FlavorProfile.tsx";
import { Credit } from "../shared/PartyResult.tsx";
import { Glass, TasteBar, TasteKey } from "../shared/TasteBars.tsx";
import { TasteWords } from "../shared/TasteWords.tsx";
import {
  ActionForm,
  AdminLink,
  Breadcrumb,
  Field,
  GroupError,
  secondary,
  Toggle,
  type FormBindings,
} from "./forms.tsx";
import { Copy, Section } from "./parts.tsx";
import { Setting, useSettings } from "./party-parts.tsx";

interface Answers {
  readonly stops: Readonly<Record<string, number | null>>;
  /** In the order they were picked. */
  readonly words: readonly string[];
  readonly none: boolean;
}

/** Tasting alone: the switches, the bars and the words on one page. */
export function Taste({ view, ...bindings }: FormBindings & { view: TasteView }) {
  const { editing, form, guidance, path, style } = view;
  const element = useRef<HTMLDivElement>(null);
  const settings = useSettings(view.settings, { ...bindings, path: `${path}/taste` });
  // The page reads its data again after a switch, but it stays the same tasting.
  const [id] = useState(view.fields.id!);
  const [answers, setAnswers] = useState<Answers>({
    stops: Object.fromEntries(form.bars.map(({ key, selected }) => [key, selected ?? null])),
    words: form.picks,
    none: form.none,
  });
  // What was on once has been seen, also after it is switched off.
  const [wasHinted, setWasHinted] = useState(false);
  const [guide, setGuide] = useState("");
  const isHinted = !editing && view.settings.predictions;
  useEffect(() => {
    if (isHinted) setWasHinted(true);
  }, [isHinted]);
  useEffect(() => {
    if (style) setGuide(style.code);
  }, [style?.code]);
  // A draft from before a lock comes back in the form's own fields. The form's next render would
  // write the page's state over the hidden ones, so they are read before it.
  useLayoutEffect(() => {
    const fields = new FormData(element.current!.querySelector("form")!);
    const text = (name: string) => {
      const value = fields.get(name);
      return typeof value === "string" ? value : "";
    };
    const ticked = [...form.suggestions, ...form.extra].filter((word) => text(`word_${word}`));
    const order = text("order").split(",");
    setAnswers({
      stops: Object.fromEntries(
        form.bars.map(({ key }) => [key, text(key) === "" ? null : Number(text(key))]),
      ),
      words: [...order.filter((word) => ticked.includes(word)), ...ticked].filter(
        (word, index, all) => all.indexOf(word) === index,
      ),
      none: text("none") === "1",
    });
    if (text("hinted") === "1") setWasHinted(true);
    if (text("style")) setGuide(text("style"));
  }, []);
  const change = (next: Partial<Answers>) => setAnswers((known) => ({ ...known, ...next }));
  const switched = (name: "bjcp" | "predictions" | "public") => ({
    isOn: settings.isOn(name),
    onChange: (isOn: boolean) => settings.change(name, isOn),
  });
  const answered = Object.values(answers.stops).filter((stop) => stop !== null).length;
  return (
    <div ref={element}>
      <Breadcrumb
        title={editing ? "Change tasting" : "Solo tasting"}
        parents={
          view.tap
            ? [{ label: "Taps", href: "/admin/taps" }, view.parent]
            : [{ label: "Beverages", href: "/admin/beverages" }, view.parent]
        }
      />
      <header class="beer-head">
        <Glass glass={view.glass} />
        <div>
          <h1>{view.name}</h1>
          {view.facts && <p class="muted">{view.facts}</p>}
          {view.previous && <p class="muted">Last tasted {view.previous}</p>}
        </div>
      </header>
      {settings.error && (
        <p class="error" role="alert">
          {settings.error}
        </p>
      )}
      <div class="setting-list">
        {guidance && (
          <Setting
            title="BJCP style range"
            help={
              guidance.hasStyle
                ? "A line under each bar marks what is usual for the style."
                : "This beverage has no BJCP style yet."
            }
            disabled={!guidance.hasStyle}
            {...switched("bjcp")}
          />
        )}
        {guidance && !editing && (
          <Setting
            title="Recipe hints"
            help="A dot marks what Tapboard expects from the recipe. Once on, this tasting no longer counts as blind."
            {...switched("predictions")}
          />
        )}
        {!editing && (
          <Setting
            title="Public result"
            help="Shows on the beverage’s public Story."
            {...switched("public")}
          />
        )}
      </div>
      {guidance && (!guidance.hasStyle || style) && (
        <p>
          <AdminLink class="text-link" href={guidance.styleHref}>
            {guidance.hasStyle ? "Change the style" : "Set the style"}
          </AdminLink>
        </p>
      )}
      {style?.summary && <p class="muted">{style.summary}</p>}
      <ActionForm
        {...bindings}
        class="form taste-form"
        action={`/api${path}/${editing ? `tastings/${editing}/actions/save` : "actions/tastings"}`}
        label="Save tasting"
        fields={{
          ...view.fields,
          id,
          ...(editing ? {} : { public: settings.isOn("public") ? "1" : "0" }),
        }}
        after={
          <span class="muted">
            {answered} of {form.bars.length} bars
          </span>
        }
        conflictHelp={
          <section class="card stack" aria-labelledby="taste-conflict-heading">
            <h2 id="taste-conflict-heading">This draft was not saved</h2>
            <p>Keep this page open while you look at the newer tasting.</p>
            <div class="cluster">
              <Copy
                label="Copy note"
                text="Copy note"
                value={() =>
                  element.current!.querySelector<HTMLTextAreaElement>('textarea[name="note"]')!
                    .value
                }
              />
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
          defaultValue=""
          value={guide}
          hidden
        />
        {!editing && (
          <input
            type="text"
            name="hinted"
            aria-label="Recipe hints were shown"
            defaultValue="0"
            value={wasHinted ? "1" : "0"}
            hidden
          />
        )}
        <p class="muted">
          {editing
            ? "Only what you change is updated."
            : "Skip what you can’t tell. Tap a chosen step again to clear it."}
        </p>
        <TasteKey hasHint={form.bars.some(({ shown }) => shown != null)} usual={style?.name} />
        <GroupError name="answers" />
        <div class="taste-bars">
          {form.bars.map((bar) => (
            <TasteBar
              key={bar.key}
              bar={bar}
              name={bar.key}
              hint={bar.shown}
              saved={bar.selected}
              unanswered={view.unanswered[bar.key]}
              choice={answers.stops[bar.key] ?? null}
              onChoose={(choice) => change({ stops: { ...answers.stops, [bar.key]: choice } })}
            />
          ))}
        </div>
        <input
          type="text"
          name="order"
          aria-label="Order of the words"
          defaultValue={form.picks.join(",")}
          value={answers.words.join(",")}
          hidden
        />
        <TasteWords form={form} picked={answers.words} isNone={answers.none} onChange={change}>
          <GroupError name="words" />
        </TasteWords>
        {view.reasons.length > 0 && (
          <details class="disclosure">
            <summary>Why the recipe says so</summary>
            <ul>
              {view.reasons.map((reason) => (
                <li key={reason}>{reason}</li>
              ))}
            </ul>
          </details>
        )}
        <Field label="Private note">
          <textarea name="note" rows={3} maxLength={2000} defaultValue={view.note ?? ""} />
        </Field>
        {view.hasGreen && (
          <Toggle name="green" value="1" checked={view.green}>
            Still tastes green
            <small>Keeps this result out of Calibration.</small>
          </Toggle>
        )}
      </ActionForm>
      {style && <Credit source={style.source} />}
    </div>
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
