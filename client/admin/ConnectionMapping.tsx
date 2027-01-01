import { useEffect, useLayoutEffect, useRef, useState } from "preact/hooks";
import type {
  ChoiceGroup,
  LoadedMapping,
  MappingCheck,
  MappingFormRow,
  MappingView,
  ReceivedField,
} from "../../src/shared/web/admin-connections.ts";
import { Choice } from "../shared/components/Choice.tsx";
import { PARENTS, useRows } from "./ConnectionFields.tsx";
import { formFields, useFormCheck } from "./form-check.ts";
import { fieldControls, writeField } from "./form-fields.ts";
import {
  ActionForm,
  AdminLink,
  Breadcrumb,
  Field,
  secondary,
  useAction,
  type FormBindings,
} from "./forms.tsx";
import { withoutMessage } from "./navigation.ts";
import { Section, Time } from "./parts.tsx";
import { requestMessage } from "./session.ts";
import { useWhileShown } from "./view.tsx";

const ROW_FIELDS = ["field", "is", "scale", "offset", "belongs"] as const;

const Groups = ({ groups, value }: { groups: readonly ChoiceGroup[]; value: string }) => (
  <>
    {groups.map(({ label, options }) => (
      <optgroup key={label} label={label}>
        {options.map((option) => (
          <Choice key={option.value} value={option.value} selected={option.value === value}>
            {option.label}
          </Choice>
        ))}
      </optgroup>
    ))}
  </>
);

/** What a device's fields mean: the last message on top, and one row for each field below. */
export function ConnectionMapping({ view, ...bindings }: FormBindings & { view: MappingView }) {
  const { api, refresh } = bindings;
  const base = `/admin/connections/${encodeURIComponent(view.id)}`;
  const actions = `/api${base}/mapping/actions`;
  const { words, maxRows, received } = view;
  const empty: MappingFormRow = {
    field: "",
    is: "",
    scale: "",
    offset: "",
    belongs: view.firstTarget,
  };
  const area = useRef<HTMLDivElement>(null);
  const [places, setRows] = useRows(api, "mapping", view.rows, {
    max: maxRows,
    spare: 1,
    area,
    control: (place) => `row_${place}_field`,
    same: [
      (row, before) =>
        row.field === before.field && row.is === before.is && row.belongs === before.belongs,
      (row, before) => row.field === before.field,
    ],
    nameOf: ({ field }) => field,
  });
  const rows = places.length;
  /** What to write once there are rows for it, and the field to go to then. */
  const next = useRef<{ values: Record<string, string>; focus: string } | undefined>(undefined);
  const [writes, setWrites] = useState(0);
  const [loaded, setLoaded] = useState<readonly MappingFormRow[]>([]);
  const [used, setUsed] = useState<readonly string[]>(view.rows.map(({ field }) => field));
  const { answer, error, ask } = useFormCheck<MappingCheck>(api, `${actions}/preview`);
  const check = answer ?? view.check;

  // A message that arrives changes what the previews say.
  useWhileShown(() => {
    if (received) refresh();
  });

  const form = () => area.current!.querySelector("form")!;
  function write(values: Record<string, string>, focus: string, count = rows) {
    next.current = { values, focus };
    if (count > rows) setRows(count);
    setWrites((number) => number + 1);
  }
  useLayoutEffect(() => {
    const pending = next.current;
    if (!pending) return;
    next.current = undefined;
    const controls = fieldControls(form());
    for (const [name, value] of Object.entries(pending.values)) {
      const control = controls.get(name);
      if (control) writeField(control, value);
    }
    form().dispatchEvent(new Event("input", { bubbles: true }));
    controls.get(pending.focus)?.focus();
  }, [writes]);

  const usedNow = () => {
    const fields = formFields(form());
    return Array.from({ length: rows }, (_, index) => fields[`row_${index}_field`] ?? "");
  };
  function noteEdit() {
    setUsed(usedNow());
    ask(formFields(form()));
  }
  // The form already holds what another device saved.
  useLayoutEffect(() => setUsed(usedNow()), [view.revision, rows]);
  // Another mapping was saved or another message came, so the last answer is about an old one.
  useEffect(() => {
    if (answer) ask(formFields(form()));
  }, [view.revision, JSON.stringify(received)]);

  const freeRow = used.findIndex((name) => name.trim() === "");
  function map({ field, use }: ReceivedField) {
    if (use === "time") {
      write({ timeField: field }, "timeField");
      return;
    }
    const known = used.indexOf(field);
    if (known >= 0) {
      fieldControls(form()).get(`row_${known}_is`)?.focus();
      return;
    }
    const row = freeRow < 0 ? rows : freeRow;
    write({ [`row_${row}_field`]: field }, `row_${row}_is`, row + 1);
  }
  const isFull = rows >= maxRows && freeRow < 0;

  function load({ timeField, rows: mapping }: LoadedMapping) {
    const count = Math.min(maxRows, Math.max(rows, mapping.length + 1));
    const values: Record<string, string> = { timeField };
    for (let index = 0; index < count; index += 1) {
      const row = mapping[index] ?? empty;
      for (const name of ROW_FIELDS) values[`row_${index}_${name}`] = row[name];
    }
    setLoaded(mapping);
    write(values, "row_0_field", count);
  }

  const targets = view.belongs.flatMap(({ options }) => options.map(({ value }) => value));
  /** A Tap or Equipment that a row names but that isn't there. The server says so under the row. */
  const missing = [
    ...new Set([empty, ...view.rows, ...loaded].map(({ belongs }) => belongs)),
  ].filter((target) => !targets.includes(target));

  return (
    <>
      <Breadcrumb title={view.title} parents={[...PARENTS, { label: view.name, href: base }]} />
      <header class="page-header">
        <h1>{view.title}</h1>
        <p>{words.intro}</p>
      </header>
      {!view.firstTarget && (
        <p class="notice">
          There is nothing to map to yet. Add <AdminLink href="/admin/taps/new">a Tap</AdminLink> or{" "}
          <AdminLink href="/admin/equipment/new">Equipment</AdminLink> first.
        </p>
      )}
      {received && (
        <Inspector
          received={received}
          nothing={words.nothing}
          noun={words.noun}
          used={used}
          isFull={isFull}
          onMap={map}
        />
      )}
      {view.canFindTopics && <FindTopics action={`${actions}/find`} {...bindings} />}
      <Section
        id="mapping-heading"
        title={words.list}
        intro={view.hasMessage || received ? words.previews : words.nothing}
      >
        <div ref={area} onInput={noteEdit}>
          <ActionForm
            {...bindings}
            action={`/api${base}/actions/mapping`}
            fields={{ updatedAt: view.revision }}
            label="Save mapping"
            class="form form--wide"
            conflictHelp={<p>Check the mapping, then save again.</p>}
            after={
              <AdminLink class={secondary} href={base}>
                Cancel
              </AdminLink>
            }
          >
            <datalist id="mapping-fields">
              {view.fieldNames.map(({ value, label }) => (
                <option key={value} value={value}>
                  {label}
                </option>
              ))}
            </datalist>
            {places.map((saved, index) => {
              const row = saved ?? empty;
              const said = check.rows[index];
              return (
                <div
                  key={index}
                  class={view.canFindTopics ? "mapping-row mapping-row--long" : "mapping-row"}
                  role="group"
                  aria-label={`${words.noun} ${index + 1}`}
                >
                  <Field label={words.noun}>
                    <input
                      name={`row_${index}_field`}
                      defaultValue={row.field}
                      maxLength={256}
                      list="mapping-fields"
                      autoComplete="off"
                      autoCapitalize="none"
                      spellcheck={false}
                    />
                  </Field>
                  <Field label="What it is">
                    <select name={`row_${index}_is`}>
                      <option value="">Not used</option>
                      <Groups groups={view.choices} value={row.is} />
                    </select>
                  </Field>
                  <Field label="Scale">
                    <input
                      name={`row_${index}_scale`}
                      defaultValue={row.scale}
                      maxLength={64}
                      inputMode="decimal"
                      placeholder="1"
                      autoComplete="off"
                    />
                  </Field>
                  <Field label="Offset">
                    <input
                      name={`row_${index}_offset`}
                      defaultValue={row.offset}
                      maxLength={64}
                      placeholder="0"
                      autoComplete="off"
                    />
                  </Field>
                  <Field label="Belongs to">
                    <select name={`row_${index}_belongs`}>
                      {missing.map((target) => (
                        <Choice key={target} value={target} selected={target === row.belongs}>
                          Choose
                        </Choice>
                      ))}
                      <Groups groups={view.belongs} value={row.belongs} />
                    </select>
                  </Field>
                  <div class="mapping-row__preview" aria-live="polite">
                    <Said said={said} />
                  </div>
                </div>
              );
            })}
            {rows < maxRows && (
              <button class={secondary} type="button" onClick={() => setRows(rows + 1)}>
                Add {words.noun.toLowerCase()}
              </button>
            )}
            <p class="muted">
              A value becomes {received ? "field" : "sensor"} × scale + offset, in the unit you
              choose.
            </p>
            {view.timeField !== null && (
              <>
                <Field
                  label="Time field (optional)"
                  help="When the device measured. Only needed when it sends stored readings later. It can be ISO time with an offset, or Unix seconds or milliseconds."
                >
                  <input
                    name="timeField"
                    defaultValue={view.timeField}
                    maxLength={256}
                    list="mapping-fields"
                    autoComplete="off"
                    autoCapitalize="none"
                    spellcheck={false}
                  />
                </Field>
                <div aria-live="polite">
                  <Said said={check.time} />
                </div>
              </>
            )}
            {check.taken.map((job) => (
              <div class="notice" key={job.name}>
                <fieldset class="fieldset">
                  <legend>{job.text}</legend>
                  {job.answers.map(({ value, label }) => (
                    <label class="choice" key={value}>
                      <input type="radio" name={job.name} value={value} />
                      <span>{label}</span>
                    </label>
                  ))}
                </fieldset>
              </div>
            ))}
            {error && (
              <p class="error" role="alert">
                {error}
              </p>
            )}
          </ActionForm>
        </div>
      </Section>
      <MappingFile
        api={api}
        json={check.json}
        exportHref={`${base}/mapping.json`}
        onLoad={async (mapping) =>
          load(await api.mutate<LoadedMapping>(`${actions}/load`, { mapping }))
        }
      />
    </>
  );
}

const Said = ({ said }: { said: MappingCheck["time"] | undefined }) => (
  <>
    {said?.problems.map((problem) => (
      <p class="mapping-row__problem" key={problem}>
        {problem}
      </p>
    ))}
    {said?.preview && <p class="muted">{said.preview}</p>}
  </>
);

/** The fields of the last message, to pick from. Text is never kept, so it isn't shown. */
function Inspector({
  received,
  nothing,
  noun,
  used,
  isFull,
  onMap,
}: {
  received: NonNullable<MappingView["received"]>;
  nothing: string;
  noun: string;
  used: readonly string[];
  isFull: boolean;
  onMap: (field: ReceivedField) => void;
}) {
  return (
    <Section
      id="received-heading"
      title="Last message"
      intro={
        received.at ? (
          <>
            Received <Time time={received.at} />. Text isn't kept, so only its type shows.
          </>
        ) : undefined
      }
    >
      {received.fields.length === 0 ? (
        <p class="empty-state">{received.at ? "It was empty." : nothing}</p>
      ) : (
        <table class="table">
          <caption class="sr-only">Fields of the last message</caption>
          <thead>
            <tr>
              <th scope="col">{noun}</th>
              <th scope="col">Type</th>
              <th scope="col">Value</th>
              <th scope="col">
                <span class="sr-only">Map it</span>
              </th>
            </tr>
          </thead>
          <tbody>
            {received.fields.map((field) => {
              const isUsed = used.includes(field.field);
              return (
                <tr key={field.field}>
                  <th scope="row">
                    <code>{field.field}</code>
                  </th>
                  <td data-label="Type">{field.type}</td>
                  <td data-label="Value">
                    {field.value || "—"}
                    {field.note && <small class="connection-line">{field.note}</small>}
                  </td>
                  <td>
                    {field.use && (
                      <button
                        class={secondary}
                        type="button"
                        aria-label={`${field.use === "time" ? "Use as time" : isUsed ? "Go to" : "Map"} ${field.field}`}
                        disabled={field.use === "value" && !isUsed && isFull}
                        onClick={() => onMap(field)}
                      >
                        {field.use === "time" ? "Use as time" : isUsed ? "Go to" : "Map"}
                      </button>
                    )}
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
      )}
    </Section>
  );
}

function FindTopics({ action, api, revision, refresh }: FormBindings & { action: string }) {
  const { pending, notice, error, submit } = useAction({
    api,
    revision,
    refresh,
    saved: refresh,
    // It only listens, so leaving the page drops nothing.
    isSave: () => false,
  });
  return (
    <Section
      id="find-topics-heading"
      title="Find topics"
      intro="Listens to the broker for 10 seconds and shows what arrives. Nothing of it is saved or counted."
    >
      <form
        class="form"
        onSubmit={(event) => {
          event.preventDefault();
          void submit(action, formFields(event.currentTarget));
        }}
      >
        <Field
          label="Topic to listen to"
          help="A # at the end stands for everything below it, and # alone for every topic the broker lets you read."
        >
          <input
            name="topicFilter"
            maxLength={256}
            placeholder="scale/#"
            autoComplete="off"
            autoCapitalize="none"
            spellcheck={false}
          />
        </Field>
        <div class="form-actions">
          <button class={secondary} type="submit" disabled={pending}>
            Find topics
          </button>
          <output class="autosave-status" aria-live="polite">
            {pending ? "Listening…" : notice}
          </output>
        </div>
        {error && (
          <p class="error" role="alert">
            {error}
          </p>
        )}
      </form>
      <p class="muted">
        Many devices let the broker store their last message. Nobody can tell how old it is, so
        Tapboard shows it and waits for the next one. A device has to send at least every few
        minutes, or its readings count as old.
      </p>
      <p class="muted">
        Tapboard never reads its own live state back. It can't recognize a value another program
        calculates from it, so don't choose such a topic for a Tap.
      </p>
    </Section>
  );
}

/** The mapping as text, to keep or to use for another device. */
function MappingFile({
  api,
  json,
  exportHref,
  onLoad,
}: Pick<FormBindings, "api"> & {
  json: string;
  exportHref: string;
  onLoad: (json: string) => Promise<void>;
}) {
  const [text, setText] = useState<string>();
  const [status, setStatus] = useState("");
  const [error, setError] = useState("");
  const details = useRef<HTMLDetailsElement>(null);
  /** What was typed and isn't loaded into the form yet. */
  const typed = useRef<string | undefined>(undefined);
  typed.current = text === json ? undefined : text;
  const isTyped = typed.current !== undefined;
  // It isn't saved by itself, so `ActionForm` can't keep it.
  useLayoutEffect(() => {
    const key = `${withoutMessage(location.href)}|mapping as JSON`;
    const draft = api.takeDraft(key)?.fields.get("mapping");
    if (draft) {
      setText(draft.value);
      setStatus("What you typed before the lock is back.");
      details.current!.open = true;
    }
    const forget = api.watchUnsaved(() => typed.current !== undefined);
    return () => {
      forget();
      if (api.state.peek() === "locked" && typed.current !== undefined)
        api.keepDraft(key, new Map([["mapping", { value: typed.current, synced: "" }]]));
    };
  }, []);
  useLayoutEffect(() => (isTyped ? api.holdReload() : undefined), [isTyped]);
  return (
    <details ref={details} class="disclosure">
      <summary>
        Advanced: mapping as JSON<small>Copy, edit, import or export it.</small>
      </summary>
      <form
        class="form"
        onSubmit={(event) => {
          event.preventDefault();
          setError("");
          setStatus("");
          void onLoad(text ?? json)
            .then(() => {
              setText(undefined);
              setStatus("Loaded into the form. Save the mapping to use it.");
            })
            .catch((failure: unknown) => setError(`Not loaded. ${requestMessage(failure)}`));
        }}
      >
        <Field label="Mapping file">
          <input
            type="file"
            accept=".json,application/json"
            onChange={(event) => {
              const file = event.currentTarget.files?.[0];
              if (!file) return;
              setError("");
              void file.text().then(
                (content) => {
                  setText(content);
                  setStatus(`${file.name} is ready to load.`);
                },
                () => setError("The file could not be read."),
              );
            }}
          />
        </Field>
        <Field label="Mapping">
          <textarea
            class="code-text"
            rows={14}
            spellcheck={false}
            autoCapitalize="none"
            required
            value={text ?? json}
            onInput={(event) => setText(event.currentTarget.value)}
          />
        </Field>
        <p class="muted">
          Loading fills in the form above and saves nothing. A mapping never holds a key.
        </p>
        <div class="form-actions">
          <button class={secondary} type="submit">
            Load into the form
          </button>
          <a class={secondary} href={exportHref} target="_top" download>
            Export saved mapping
          </a>
          <output class="autosave-status" aria-live="polite">
            {status}
          </output>
        </div>
        {error && (
          <p class="error" role="alert">
            {error}
          </p>
        )}
      </form>
    </details>
  );
}
