import { useEffect, useState } from "preact/hooks";
import type {
  JudgingSetup,
  SoloSheetView,
  SoloStartView,
} from "../../src/shared/web/admin-judging.ts";
import type { JudgeEditor } from "../../src/shared/web/party.ts";
import { actionKey } from "../shared/action-key.ts";
import { Choice } from "../shared/components/Choice.tsx";
import { Entry, JudgingReadout } from "../shared/JudgingForm.tsx";
import { AdminLink, Breadcrumb, Field, primary, secondary, type FormBindings } from "./forms.tsx";
import { JudgingSheet } from "./JudgingSheet.tsx";
import { readDraft, writeDraft } from "./sheet-drafts.ts";
import { AdminView, EVENTS, useOpen, type PageProps } from "./view.tsx";

const SOLO = "/admin/tastings/solo";
const PARENTS = [
  EVENTS,
  { label: "BJCP Judging", href: "/admin/judging" },
  { label: "Solo", href: "/admin/judging/solo" },
];

/** `/admin/tastings/solo/start` and `/admin/tastings/solo/:id`. */
export function SoloJudging(opened: PageProps) {
  // A choice made here is only in the address, also when the page opens again after a lock.
  const [url, setUrl] = useState(location.pathname + location.search);
  const page = { ...opened, url };
  const resource = `${page.path.replace("/admin", "/api/admin")}/view`;
  // An open sheet never follows changes made elsewhere.
  const common = { ...page, resource, heading: "BJCP scoresheet", isLive: false };
  return page.path === `${SOLO}/start` ? (
    <AdminView<SoloStartView> {...common}>
      {(view, bindings) => <Start view={view} url={url} choose={setUrl} {...bindings} />}
    </AdminView>
  ) : (
    <AdminView<SoloSheetView> {...common}>
      {(view, bindings) => <Saved view={view} path={page.path} {...bindings} />}
    </AdminView>
  );
}

function Heading({ name }: { name: string }) {
  return (
    <>
      <Breadcrumb parents={PARENTS} title={name} />
      <header class="page-header">
        <h1>BJCP scoresheet</h1>
        <p>{name}</p>
      </header>
    </>
  );
}

/**
 * The type and style that the rest of the form depends on. The page reads the form for a choice
 * and keeps it in its address. Until that form is there, `ready` says not to go on.
 */
export function StyleChoice({
  setup,
  choose,
  ready,
}: {
  setup: JudgingSetup;
  choose: (choice: { format: string; styleId: string }) => void;
  ready: (isReady: boolean) => void;
}) {
  const [asked, setAsked] = useState({ format: setup.format, styleId: setup.style?.id ?? "" });
  const isReady =
    asked.format === setup.format &&
    setup.style !== null &&
    (asked.styleId === "" || asked.styleId === setup.style.id);
  useEffect(() => ready(isReady), [isReady]);
  const open = (choice: typeof asked) => {
    setAsked(choice);
    choose(choice);
  };
  return (
    <>
      <Field label="Beverage type">
        <select
          value={asked.format}
          onChange={(event) => open({ format: event.currentTarget.value, styleId: "" })}
        >
          {setup.formats.map(({ value, label }) => (
            <option key={value} value={value}>
              {label}
            </option>
          ))}
        </select>
      </Field>
      <Field label="Judging style">
        <select
          required
          value={asked.styleId || (isReady ? setup.style.id : "")}
          onChange={(event) => open({ format: asked.format, styleId: event.currentTarget.value })}
        >
          <option value="">Choose a style</option>
          {setup.styles.map(({ id, label }) => (
            <option key={id} value={id}>
              {label}
            </option>
          ))}
        </select>
      </Field>
    </>
  );
}

/** What the judges are told about the entry. */
export function EntryFields({ setup }: { setup: JudgingSetup }) {
  return (
    <>
      <Field label="Entry number">
        <input name="entryNumber" maxLength={40} placeholder="Unknown" />
      </Field>
      <Field label="Special ingredients">
        <textarea name="specialIngredients" rows={2} maxLength={1000} />
      </Field>
      <Field label="Serving format">
        <select name="serving">
          {setup.servings.map((serving) => (
            <Choice key={serving} value={serving} selected={serving === "Draft"}>
              {serving}
            </Choice>
          ))}
        </select>
      </Field>
      {setup.style?.declarations.map(({ key, label, required, options }) => (
        <Field key={`${setup.style!.id}.${key}`} label={required ? label : `${label} (optional)`}>
          {options ? (
            <select name={`declaration.${key}`}>
              <option value={required ? "Unknown" : ""}>
                {required ? "Unknown" : "Unspecified"}
              </option>
              {options.map((option) => (
                <option key={option}>{option}</option>
              ))}
            </select>
          ) : (
            <input
              name={`declaration.${key}`}
              maxLength={500}
              placeholder={required ? "Unknown" : undefined}
            />
          )}
        </Field>
      ))}
    </>
  );
}

const sheetKey = (evaluation: string) => `solo:${evaluation}`;

function Start({
  view,
  url,
  choose,
  ...bindings
}: FormBindings & { view: SoloStartView; url: string; choose: (url: string) => void }) {
  const [isReady, setIsReady] = useState(false);
  const open = useOpen();
  const { beverage, setup, editor, kegs } = view;
  const [fillId, setFillId] = useState(view.fillId);
  const query = new URLSearchParams(url.split("?")[1]);
  const evaluation = query.get("evaluation");
  const kept = evaluation === null ? undefined : readDraft(`${sheetKey(evaluation)}:0`);
  const address = (changes: Record<string, string>) =>
    `${SOLO}/start?${new URLSearchParams({ beverage: beverage.id, ...(fillId ? { fill: fillId } : {}), ...changes }).toString()}`;
  if (evaluation !== null && kept && editor && setup.style?.id === kept.values.styleId)
    return (
      <>
        <Heading name={beverage.name} />
        <FirstSheet
          {...bindings}
          evaluation={evaluation}
          setup={setup}
          editor={editor}
          values={kept.values}
        />
      </>
    );
  return (
    <>
      <Heading name={beverage.name} />
      <p>Tapboard implements BJCP scoring independently, for tasting and education.</p>
      <form
        class="form"
        aria-label="Entry"
        onSubmit={(event) => {
          event.preventDefault();
          const id = actionKey();
          const values = {
            ...Object.fromEntries(
              Array.from(new FormData(event.currentTarget)).filter(
                (field): field is [string, string] => typeof field[1] === "string",
              ),
            ),
            beverage: beverage.id,
            fill: fillId,
            format: setup.format,
            styleId: setup.style!.id,
          };
          writeDraft(`${sheetKey(id)}:0`, { at: Date.now(), values, submissionId: actionKey() });
          open(address({ format: setup.format, styleId: setup.style!.id, evaluation: id }));
        }}
      >
        <StyleChoice
          setup={setup}
          ready={setIsReady}
          choose={(choice) => {
            const next = address(choice);
            history.replaceState(history.state, "", next);
            choose(next);
          }}
        />
        {kegs.length > 0 && (
          <Field label="Poured from">
            <select value={fillId} onChange={(event) => setFillId(event.currentTarget.value)}>
              <option value="">Not recorded</option>
              {kegs.map((keg) => (
                <option key={keg.fillId} value={keg.fillId}>
                  {keg.label}
                </option>
              ))}
            </select>
          </Field>
        )}
        {setup.style && <EntryFields setup={setup} />}
        <div class="form-actions">
          <button class={primary} type="submit" disabled={!isReady}>
            Start evaluation
          </button>
        </div>
      </form>
    </>
  );
}

const SETUP_FIELD =
  /^(?:beverage|fill|format|styleId|entryNumber|specialIngredients|serving)$|^declaration\./u;

function FirstSheet({
  evaluation,
  setup,
  editor,
  values,
  ...bindings
}: FormBindings & {
  evaluation: string;
  setup: JudgingSetup;
  editor: JudgeEditor;
  values: Readonly<Record<string, string>>;
}) {
  const [fields] = useState(() =>
    Object.fromEntries(Object.entries(values).filter(([name]) => SETUP_FIELD.test(name))),
  );
  const [entry] = useState(() => ({
    ...editor.entry,
    number: fields.entryNumber || "Unknown",
    serving: fields.serving as JudgeEditor["entry"]["serving"],
    ingredients: fields.specialIngredients ?? "",
    declarations: setup.style!.declarations.flatMap(({ key, label, required }) => {
      const value = fields[`declaration.${key}`] || (required ? "Unknown" : "");
      return value ? [{ label, value }] : [];
    }),
  }));
  return (
    <>
      <Entry entry={entry} />
      <JudgingSheet
        {...bindings}
        editor={{ ...editor, entry }}
        action={`/api${SOLO}/${evaluation}/actions/save`}
        draft={sheetKey(evaluation)}
        saves={[]}
        fields={fields}
      />
    </>
  );
}

function Saved({ view, path, ...bindings }: FormBindings & { view: SoloSheetView; path: string }) {
  const { beverage, editor, older, history, context } = view;
  const id = path.slice(SOLO.length + 1);
  const shown = older ?? editor;
  return (
    <>
      <Heading name={beverage.name} />
      <Entry entry={editor.entry} />
      <details class="party-section">
        <summary>Evaluation context</summary>
        <dl class="key-value-list">
          {context.map(([label, value]) => (
            <div key={label}>
              <dt>{label}</dt>
              <dd>{value}</dd>
            </div>
          ))}
        </dl>
      </details>
      <p role="status">
        {older ? `Revision ${older.revision}` : "Saved"} · {shown.total} / 50 · {shown.rank}
      </p>
      <div class="cluster">
        <AdminLink class={secondary} href={`${SOLO}/start?beverage=${beverage.id}`}>
          Start new evaluation
        </AdminLink>
        <AdminLink
          class={secondary}
          href={`${path}/print${older ? `?revision=${older.revision}` : ""}`}
        >
          Print evaluation
        </AdminLink>
      </div>
      <details class="party-section">
        <summary>Revision history</summary>
        <ul>
          {history.map(({ revision, total }) => (
            <li key={revision}>
              <AdminLink class="text-link" href={`${path}?revision=${revision}`}>
                Revision {revision} · {total} / 50
              </AdminLink>
            </li>
          ))}
        </ul>
      </details>
      {older ? (
        <>
          <JudgingReadout editor={older} />
          <p>
            <AdminLink class="text-link" href={path}>
              Open the latest revision
            </AdminLink>
          </p>
        </>
      ) : (
        <JudgingSheet
          {...bindings}
          editor={editor}
          action={`/api${path}/actions/save`}
          draft={sheetKey(id)}
          saves={view.saves}
          fields={{ beverage: beverage.id }}
        />
      )}
    </>
  );
}
