import type { ComponentChildren } from "preact";
import { useLayoutEffect, useRef } from "preact/hooks";
import { Choice } from "./components/Choice.tsx";
import type { EntryView, JudgeEditor, JudgingPage } from "../../src/shared/web/party.ts";

/** What the page does for a sheet in the console. The guest page's sheet is run by `judging.js`. */
export interface SheetControl {
  /** Each category's score as it stands. An empty one is unanswered. */
  readonly scores: Readonly<Record<string, string>>;
  readonly score: (category: string, value: string) => void;
  readonly edited: () => void;
  readonly submit: () => void;
  readonly pending: boolean;
  readonly profile: { readonly isSaved: boolean; readonly clear: () => void };
  /** What the last save said, above its button. */
  readonly status: ComponentChildren;
}

export function Entry({ entry }: { readonly entry: EntryView }) {
  const format =
    entry.format === "cider" ? "Cider / Perry" : entry.format === "mead" ? "Mead" : "Beer";
  const unknown = entry.declarations.filter(({ value }) => value === "Unknown").length;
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
      {entry.declarations.length > 0 && (
        <details class="judging-declarations">
          <summary>Entry declarations{unknown > 0 && " · " + unknown + " unknown"}</summary>
          <dl class="judging-declaration-list">
            {entry.declarations.map(({ label, value }) => (
              <div key={label}>
                <dt>{label}</dt>
                <dd>{value}</dd>
              </div>
            ))}
          </dl>
        </details>
      )}
    </>
  );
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
  return (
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
      />
    </label>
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
  return (
    <label class="field">
      {label}
      <select name={name}>
        <option value="">{placeholder}</option>
        {options.map((option) => (
          <Choice value={option} selected={option === value} key={option}>
            {option}
          </Choice>
        ))}
      </select>
    </label>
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
  return (
    <label class="field">
      {children}
      <textarea
        name={name}
        rows={rows}
        maxLength={max}
        defaultValue={value}
        required={required ?? false}
      />
    </label>
  );
}

/** The keys that move a slider, so also the ones that can choose the zero it already shows. */
const SLIDER_KEYS = /^(?:Home|End|Arrow(?:Left|Right|Up|Down)|Page(?:Up|Down))$/u;

function CategoryScale({
  label,
  max,
  value = "",
  change,
}: {
  readonly label: string;
  readonly max: number;
  readonly value?: string | undefined;
  readonly change?: ((value: string) => void) | undefined;
}) {
  const scale = useRef<HTMLInputElement>(null);
  const unanswered = value === "";
  useLayoutEffect(() => {
    if (change) scale.current?.setCustomValidity(unanswered ? "Choose a whole-point score." : "");
  }, [unanswered]);
  const step = (by: number) =>
    change && (() => change(String(Math.max(0, Math.min(max, Number(value) + by)))));
  const chooseZero = change && (() => unanswered && change(scale.current!.value));
  return (
    <div class="judging-scale" data-score-interface hidden={!change}>
      <div class="judging-scale-heading">
        <output aria-hidden="true" data-score-value>
          {!change
            ? "Unanswered"
            : unanswered
              ? `Unanswered · ${max} points possible`
              : `${value} / ${max}`}
        </output>
        <button
          type="button"
          class="button button--secondary button--touch"
          aria-label={"Clear " + label + " score"}
          data-clear-score
          hidden={unanswered}
          onClick={
            change &&
            (() => {
              change("");
              scale.current?.focus();
            })
          }
        >
          Clear
        </button>
      </div>
      <div class="judging-points">
        <button
          type="button"
          class="button button--secondary button--touch"
          aria-label={"Decrease " + label}
          data-step="-1"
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
          {...(change
            ? {
                value: value || "0",
                "aria-valuetext": unanswered ? "Unanswered" : `${value} out of ${max}`,
                onInput: (event: { currentTarget: HTMLInputElement }) =>
                  change(event.currentTarget.value),
                // A tap or key at the end where the slider already stands chooses that zero.
                onPointerUp: chooseZero,
                onKeyUp: (event: KeyboardEvent) => SLIDER_KEYS.test(event.key) && chooseZero!(),
              }
            : { defaultValue: "0" })}
        />
        <button
          type="button"
          class="button button--secondary button--touch"
          aria-label={"Increase " + label}
          data-step="1"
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
  party,
  path,
  control,
}: {
  readonly editor: JudgeEditor;
  readonly party: Pick<JudgingPage, "setupFields" | "scoreDraftKey" | "allowGuess">;
  readonly path: string;
  readonly control?: SheetControl;
}) {
  const { fields, sheet, judge, scoring } = editor;
  const review = useRef<HTMLDialogElement>(null);
  const scored = control
    ? scoring.categories.flatMap(({ key, label, max }) => {
        const score = control.scores[key];
        return score ? [{ label, max, score }] : [];
      })
    : [];
  const total = scored.reduce((sum, { score }) => sum + Number(score), 0);
  const band = editor.bands.find(({ minimum }) => total >= minimum)?.label;
  return (
    <form
      method="post"
      onInput={control?.edited}
      onSubmit={
        control &&
        ((event) => {
          event.preventDefault();
          review.current?.close();
          control.submit();
        })
      }
      action={path}
      class="form judging-form"
      data-judging-form
      data-draft={party.scoreDraftKey}
      data-courtesy={editor.courtesy}
    >
      {party.setupFields?.map(({ key, value }) => (
        <input key={key} type="hidden" name={key} value={value} />
      ))}
      <input type="hidden" name="submissionId" value={editor.submissionId} />
      <input type="hidden" name="expectedRevision" value={editor.revision} />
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
              data-clear-profile
              hidden={!control?.profile.isSaved}
              onClick={control?.profile.clear}
            >
              Clear saved judge profile
            </button>
          </details>
        </>
      )}
      {scoring.categories.map(({ key, label, max, guidance }) => {
        const score = fields["score." + key] ?? sheet?.scores[key];
        const name = "observation." + key;
        const observation = fields[name] ?? sheet?.observations[key] ?? "";
        return (
          <fieldset
            class="card fieldset judging-category"
            data-category
            data-unanswered={control && !control.scores[key] ? "" : undefined}
            key={key}
          >
            <legend>{label}</legend>
            <label class="field" data-score-fallback hidden={!!control}>
              {label} score
              <select
                name={"score." + key}
                required={!control}
                data-score
                {...(control ? { value: control.scores[key] ?? "" } : {})}
              >
                <option value="">Unanswered</option>
                {Array.from({ length: max + 1 }, (_, point) => (
                  <Choice
                    key={point}
                    value={String(point)}
                    selected={!control && String(point) === String(score)}
                  >
                    {point} / {max}
                  </Choice>
                ))}
              </select>
            </label>
            <CategoryScale
              label={label}
              max={max}
              value={control?.scores[key]}
              change={control && ((value) => control.score(key, value))}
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
      {party.allowGuess && (
        <Text
          label="Style guess (optional)"
          name="styleGuess"
          value={fields.styleGuess ?? sheet?.styleGuess}
          max={100}
        />
      )}
      <p class="notice" role="status" data-judging-status hidden />
      {control?.status}
      <div class="judging-progress">
        {editor.bands.map((band) => (
          <span hidden data-band={band.minimum} key={band.minimum}>
            {band.label}
          </span>
        ))}
        <output data-progress aria-live="polite">
          {control
            ? `${total} / 50 · ${scored.length} of ${scoring.categories.length} scored` +
              (scored.length === scoring.categories.length ? ` · ${band}` : "")
            : editor.total === undefined
              ? "No scores selected"
              : editor.total + " / 50"}
        </output>
        <div class="cluster">
          <button
            class="button button--secondary button--touch"
            type="button"
            data-review
            hidden={!control}
            onClick={
              control &&
              ((event) => event.currentTarget.form!.reportValidity() && review.current!.showModal())
            }
          >
            Review
          </button>
          <button
            class="button button--primary button--touch"
            type="submit"
            disabled={control?.pending}
          >
            Submit evaluation
          </button>
        </div>
      </div>
      <dialog ref={review} data-judging-review aria-labelledby="judge-review-title">
        <h2 id="judge-review-title">Review evaluation</h2>
        <dl data-review-scores>
          {scored.map(({ label, max, score }) => (
            <div key={label}>
              <dt>{label}</dt>
              <dd>
                {score} / {max}
              </dd>
            </div>
          ))}
        </dl>
        <p data-review-warning>
          {control &&
            `Total ${total} / 50 · ${band}.` +
              (total < editor.courtesy ? ` The BJCP courtesy minimum is ${editor.courtesy}.` : "")}
        </p>
        <div class="cluster">
          <button
            type="button"
            class="button button--secondary button--touch"
            data-review-close
            onClick={control && (() => review.current!.close())}
          >
            Continue editing
          </button>
          <button type="submit" class="button button--primary button--touch">
            Submit evaluation
          </button>
        </div>
      </dialog>
    </form>
  );
}

export function JudgingReadout({
  editor,
}: {
  readonly editor: Pick<JudgeEditor, "sheet" | "total" | "rank" | "scoring">;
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
