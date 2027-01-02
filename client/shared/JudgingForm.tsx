import { createContext, type ComponentChildren, type RefObject } from "preact";
import { useContext, useEffect, useId, useLayoutEffect, useRef } from "preact/hooks";
import { Choice } from "./components/Choice.tsx";
import type { EntryView, JudgeEditor } from "../../src/shared/web/party.ts";

/** What the page does for an open sheet. */
export interface SheetControl {
  readonly form: RefObject<HTMLFormElement | null>;
  /** Each category's score as it stands. An empty one is unanswered. */
  readonly scores: Readonly<Record<string, string>>;
  readonly score: (category: string, value: string) => void;
  readonly edited: () => void;
  readonly submit: () => void;
  readonly pending: boolean;
  /** What the server refused, by field name. */
  readonly errors?: Readonly<Record<string, string>> | undefined;
  readonly profile: { readonly isSaved: boolean; readonly clear: () => void };
  /** What the last save said, above its button. */
  readonly status: ComponentChildren;
}

export function Entry({
  entry,
  isPrinted,
}: {
  readonly entry: EntryView;
  /** Paper can't open the declarations. */
  readonly isPrinted?: boolean;
}) {
  const format =
    entry.format === "cider" ? "Cider / Perry" : entry.format === "mead" ? "Mead" : "Beer";
  const unknown = entry.declarations.filter(({ value }) => value === "Unknown").length;
  const declarations = (
    <dl class="judging-declaration-list">
      {entry.declarations.map(({ label, value }) => (
        <div key={label}>
          <dt>{label}</dt>
          <dd>{value}</dd>
        </div>
      ))}
    </dl>
  );
  return (
    <>
      <p>
        Entry {entry.number} · {format} · {entry.serving}
      </p>
      {entry.style && (
        <p>
          <a class="text-link" href={entry.style.url} target="_blank" rel="noopener noreferrer">
            {entry.style.code} · {entry.style.name} ({entry.edition})
          </a>
        </p>
      )}
      {entry.ingredients && <p>Special ingredients · {entry.ingredients}</p>}
      {entry.declarations.length > 0 &&
        (isPrinted ? (
          declarations
        ) : (
          <details class="judging-declarations">
            <summary>Entry declarations{unknown > 0 && " · " + unknown + " unknown"}</summary>
            {declarations}
          </details>
        ))}
    </>
  );
}

const Errors = createContext<Readonly<Record<string, string>>>({});

/** What to add to a refused field, and what to show under it. */
function useRefusal(name: string) {
  const id = useId();
  const message = useContext(Errors)[name];
  return {
    attributes: message ? { "aria-invalid": true, "aria-describedby": id } : {},
    refusal: message && (
      <small class="field__error" id={id}>
        {message}
      </small>
    ),
  };
}

function Text({
  label,
  name,
  value,
  max,
  type = "text",
  autocomplete,
  required,
}: {
  readonly label: string;
  readonly name: string;
  readonly value: string | undefined;
  readonly max: number;
  readonly type?: "text" | "email";
  readonly autocomplete?: string;
  readonly required?: boolean;
}) {
  const { attributes, refusal } = useRefusal(name);
  return (
    <div>
      <label class="field">
        {label}
        <input
          name={name}
          type={type}
          list={undefined}
          defaultValue={value ?? ""}
          maxLength={max}
          required={required ?? false}
          autoComplete={autocomplete ?? "off"}
          {...attributes}
        />
      </label>
      {refusal}
    </div>
  );
}

function Select({
  label,
  name,
  value,
  options,
  placeholder = "Unanswered",
}: {
  readonly label: string;
  readonly name: string;
  readonly value: string | undefined;
  readonly options: readonly string[];
  readonly placeholder?: string;
}) {
  const { attributes, refusal } = useRefusal(name);
  return (
    <div>
      <label class="field">
        {label}
        <select name={name} {...attributes}>
          <option value="">{placeholder}</option>
          {options.map((option) => (
            <Choice value={option} selected={option === value} key={option}>
              {option}
            </Choice>
          ))}
        </select>
      </label>
      {refusal}
    </div>
  );
}

function Notes({
  children,
  name,
  rows = 3,
  max = 4000,
  value,
  required,
}: {
  readonly children: ComponentChildren;
  readonly name: string;
  readonly rows?: number;
  readonly max?: number;
  readonly value: string;
  readonly required?: boolean;
}) {
  const { attributes, refusal } = useRefusal(name);
  return (
    <div>
      <label class="field">
        {children}
        <textarea
          name={name}
          rows={rows}
          maxLength={max}
          defaultValue={value}
          required={required ?? false}
          {...attributes}
        />
      </label>
      {refusal}
    </div>
  );
}

/** The keys that move a slider, so also the ones that can choose the zero it already shows. */
const SLIDER_KEYS = /^(?:Home|End|Arrow(?:Left|Right|Up|Down)|Page(?:Up|Down))$/u;

function CategoryScale({
  label,
  max,
  value,
  change,
}: {
  readonly label: string;
  readonly max: number;
  readonly value: string;
  readonly change: (value: string) => void;
}) {
  const scale = useRef<HTMLInputElement>(null);
  const unanswered = value === "";
  useLayoutEffect(() => {
    scale.current?.setCustomValidity(unanswered ? "Choose a whole-point score." : "");
  }, [unanswered]);
  const step = (by: number) => () => change(String(Math.max(0, Math.min(max, Number(value) + by))));
  const chooseZero = () => {
    if (unanswered) change(scale.current!.value);
  };
  return (
    <div class="judging-scale">
      <div class="judging-scale-heading">
        <output aria-hidden="true">
          {unanswered ? `Unanswered · ${max} points possible` : `${value} / ${max}`}
        </output>
        <button
          type="button"
          class="button button--secondary button--touch"
          aria-label={"Clear " + label + " score"}
          hidden={unanswered}
          onClick={() => {
            change("");
            scale.current?.focus();
          }}
        >
          Clear
        </button>
      </div>
      <div class="judging-points">
        <button
          type="button"
          class="button button--secondary button--touch"
          aria-label={"Decrease " + label}
          onClick={step(-1)}
        >
          −
        </button>
        <input
          ref={scale}
          type="range"
          min="0"
          max={max}
          step="1"
          aria-label={label + " score"}
          data-scale
          value={value || "0"}
          aria-valuetext={unanswered ? "Unanswered" : `${value} out of ${max}`}
          onInput={(event) => change(event.currentTarget.value)}
          // A tap or key at the end where the slider already stands chooses that zero.
          onPointerUp={chooseZero}
          onKeyUp={(event) => {
            if (SLIDER_KEYS.test(event.key)) chooseZero();
          }}
        />
        <button
          type="button"
          class="button button--secondary button--touch"
          aria-label={"Increase " + label}
          onClick={step(1)}
        >
          +
        </button>
      </div>
      <div class="judging-scale-endpoints" aria-hidden="true">
        <span>0</span>
        <span>{max}</span>
      </div>
    </div>
  );
}

export function JudgingForm({
  editor,
  allowGuess,
  control,
}: {
  /** With what a draft or the saved profile already holds, by field name. */
  readonly editor: JudgeEditor & { readonly fields: Readonly<Record<string, string>> };
  readonly allowGuess?: boolean | undefined;
  readonly control: SheetControl;
}) {
  const { fields, sheet, judge, scoring } = editor;
  const review = useRef<HTMLDialogElement>(null);
  const scored = scoring.categories.flatMap(({ key, label, max }) => {
    const score = control.scores[key];
    return score ? [{ label, max, score }] : [];
  });
  const total = scored.reduce((sum, { score }) => sum + Number(score), 0);
  const band = editor.bands.find(({ minimum }) => total >= minimum)?.label;
  useEffect(() => {
    const field = control.form.current?.querySelector<HTMLElement>('[aria-invalid="true"]');
    field?.closest("details")?.setAttribute("open", "");
    field?.focus();
  }, [control.errors]);
  return (
    <Errors.Provider value={control.errors ?? {}}>
      <form
        ref={control.form}
        onInput={control.edited}
        onSubmit={(event) => {
          event.preventDefault();
          review.current?.close();
          control.submit();
        }}
        class="form judging-form"
      >
        {judge ? (
          <p>
            Judge · {judge.displayName}
            {judge.status && " · " + judge.status}
          </p>
        ) : (
          <>
            <Text
              label="Display name"
              name="displayName"
              max={80}
              value={fields.displayName}
              required
            />
            <details class="card">
              <summary>Judge details (optional)</summary>
              <p class="muted">Credentials are self-reported. Email and BJCP ID are private.</p>
              <Text
                label="Real name (optional)"
                name="realName"
                max={100}
                value={fields.realName}
                autocomplete="name"
              />
              <Text
                label="Email (optional)"
                name="email"
                max={254}
                value={fields.email}
                type="email"
                autocomplete="email"
              />
              <Text label="BJCP ID (optional)" name="bjcpId" max={30} value={fields.bjcpId} />
              <Select
                label="Rank or status (optional)"
                name="judgeStatus"
                options={editor.judgeStatuses}
                value={fields.judgeStatus}
                placeholder="Choose rank or status"
              />
              <fieldset class="fieldset">
                <legend>Additional qualifications</legend>
                {editor.qualifications.map((q) => (
                  <label class="choice" key={q}>
                    <input
                      type="checkbox"
                      name={"qualification." + q}
                      value="1"
                      defaultChecked={fields["qualification." + q] === "1"}
                    />
                    {q}
                  </label>
                ))}
              </fieldset>
              <Text
                label="Other credentials"
                name="otherCredentials"
                max={200}
                value={fields.otherCredentials}
              />
              <label class="choice">
                <input
                  type="checkbox"
                  name="remember"
                  value="1"
                  defaultChecked={fields.remember === "1"}
                />{" "}
                Remember my judge profile on this device
              </label>
              <button
                type="button"
                class="button button--secondary button--touch"
                hidden={!control.profile.isSaved}
                onClick={control.profile.clear}
              >
                Clear saved judge profile
              </button>
            </details>
          </>
        )}
        {scoring.categories.map(({ key, label, max, guidance }) => {
          const name = "observation." + key;
          const observation = fields[name] ?? sheet?.observations[key] ?? "";
          return (
            <fieldset
              class="card fieldset judging-category"
              data-unanswered={control.scores[key] ? undefined : ""}
              key={key}
            >
              <legend>{label}</legend>
              <CategoryScale
                label={label}
                max={max}
                value={control.scores[key] ?? ""}
                change={(value) => control.score(key, value)}
              />
              <details>
                <summary>Judging guidance</summary>
                <p>{guidance}</p>
              </details>
              {key === "overall" ? (
                <Notes name={name} value={observation} required>
                  Overall feedback
                </Notes>
              ) : (
                <details open={!!observation}>
                  <summary>Add {label.toLowerCase()} observations</summary>
                  <Notes name={name} value={observation}>
                    <span class="sr-only">{label} observations (optional)</span>
                  </Notes>
                </details>
              )}
            </fieldset>
          );
        })}
        {(
          [
            [
              "descriptor",
              "Descriptors",
              scoring.descriptors,
              editor.intensities,
              sheet?.descriptors,
            ],
            ["fault", "Faults", scoring.faults, editor.intensities, sheet?.faults],
            [
              "scale",
              "Supplementary scales",
              scoring.scales,
              editor.scaleLevels,
              sheet?.supplementary,
            ],
          ] as const
        ).map(([prefix, label, values, levels, saved]) => (
          <details class="card" key={prefix}>
            <summary>{label} (optional)</summary>
            <div class="judging-choices">
              {values.map((value) => (
                <Select
                  key={value}
                  label={value}
                  name={prefix + "." + value}
                  value={fields[prefix + "." + value] ?? saved?.[value]}
                  options={levels}
                />
              ))}
            </div>
          </details>
        ))}
        {["Bottle", "Can"].includes(editor.entry.serving) && (
          <Notes
            name="inspection"
            rows={2}
            max={1000}
            value={fields.inspection ?? sheet?.inspection ?? ""}
          >
            {editor.entry.serving} inspection (optional)
          </Notes>
        )}
        {allowGuess && (
          <Text
            label="Style guess (optional)"
            name="styleGuess"
            value={fields.styleGuess ?? sheet?.styleGuess}
            max={100}
          />
        )}
        {control.status}
        <div class="judging-progress">
          <output data-progress aria-live="polite">
            {`${total} / 50 · ${scored.length} of ${scoring.categories.length} scored` +
              (scored.length === scoring.categories.length ? ` · ${band}` : "")}
          </output>
          <div class="cluster">
            <button
              class="button button--secondary button--touch"
              type="button"
              onClick={(event) => {
                if (event.currentTarget.form!.reportValidity()) review.current!.showModal();
              }}
            >
              Review
            </button>
            <button
              class="button button--primary button--touch"
              type="submit"
              disabled={control.pending}
            >
              Submit evaluation
            </button>
          </div>
        </div>
        <dialog ref={review} aria-labelledby="judge-review-title">
          <h2 id="judge-review-title">Review evaluation</h2>
          <dl>
            {scored.map(({ label, max, score }) => (
              <div key={label}>
                <dt>{label}</dt>
                <dd>
                  {score} / {max}
                </dd>
              </div>
            ))}
          </dl>
          <p>
            {`Total ${total} / 50 · ${band}.` +
              (total < editor.courtesy ? ` The BJCP courtesy minimum is ${editor.courtesy}.` : "")}
          </p>
          <div class="cluster">
            <button
              type="button"
              class="button button--secondary button--touch"
              onClick={() => review.current!.close()}
            >
              Continue editing
            </button>
            <button type="submit" class="button button--primary button--touch">
              Submit evaluation
            </button>
          </div>
        </dialog>
      </form>
    </Errors.Provider>
  );
}

export function JudgingReadout({
  editor,
}: {
  readonly editor: Pick<JudgeEditor, "sheet" | "total" | "rank"> & {
    readonly scoring: Pick<JudgeEditor["scoring"], "categories">;
  };
}) {
  const { sheet } = editor;
  if (!sheet) return null;
  return (
    <>
      <p>
        <strong>
          {editor.total} / 50 · {editor.rank}
        </strong>
      </p>
      {editor.scoring.categories.map(({ key, label, max }) => (
        <section class="judging-print-block" key={key}>
          <h3>
            {label} · {sheet.scores[key]} / {max}
          </h3>
          {sheet.observations[key] && <p class="judging-observation">{sheet.observations[key]}</p>}
        </section>
      ))}
      {(
        [
          ["Descriptors", sheet.descriptors],
          ["Faults", sheet.faults],
          ["Supplementary scales", sheet.supplementary],
        ] as const
      ).map(
        ([title, fields]) =>
          Object.keys(fields).length > 0 && (
            <p key={title}>
              <strong>{title}</strong> ·{" "}
              {Object.entries(fields)
                .map(([key, value]) => key + " (" + value + ")")
                .join(", ")}
            </p>
          ),
      )}
      {sheet.inspection && (
        <p>
          <strong>Inspection</strong> · {sheet.inspection}
        </p>
      )}
      {sheet.styleGuess && (
        <p>
          <strong>Style guess</strong> · {sheet.styleGuess}
        </p>
      )}
    </>
  );
}
