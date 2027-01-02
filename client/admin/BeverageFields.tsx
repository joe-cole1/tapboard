import { useEffect, useRef, useState } from "preact/hooks";
import type { ColourPicker, GlassOption } from "../../src/shared/web/admin-beverages.ts";
import { VesselSvg } from "../shared/components/VesselSvg.tsx";
import { ActionForm, Field, Toggle, type FormBindings } from "./forms.tsx";

const SAMPLE = { fillPercent: 72, color: "#D97706" };

export function GlassPicker({
  label,
  selected,
  options,
}: {
  label: string;
  selected: string;
  options: readonly GlassOption[];
}) {
  const choices = useRef<HTMLFieldSetElement>(null);
  const [picked, setPicked] = useState(selected);
  // A saved, restored or undone choice moves the buttons without an event.
  const read = () =>
    setPicked(choices.current!.querySelector<HTMLInputElement>("input:checked")?.value ?? "");
  useEffect(read);
  const current = options.find((option) => option.id === picked);
  return (
    <details class="fill-glass-picker">
      <summary>
        <span>{label}</span>
        <span class="fill-glass-picker__current">
          {current && (
            <span
              class="fill-glass-picker__graphic fill-glass-picker__graphic--current"
              aria-hidden="true"
            >
              <VesselSvg graphic={current.graphic} label={current.label} {...SAMPLE} />
            </span>
          )}
          <span>{current?.label ?? "None (style suggestion)"}</span>
        </span>
      </summary>
      <fieldset ref={choices} onChange={read}>
        <legend class="sr-only">{label}</legend>
        <label class="fill-glass-picker__option">
          <input type="radio" name="fillGlass" value="" defaultChecked={selected === ""} />
          <span class="fill-glass-picker__copy">
            <strong>None</strong>
            <small>Use style suggestion</small>
          </span>
        </label>
        {options.map((option) => (
          <label class="fill-glass-picker__option" key={option.id}>
            <input
              type="radio"
              name="fillGlass"
              value={option.id}
              defaultChecked={selected === option.id}
            />
            <span class="fill-glass-picker__copy">
              <span class="fill-glass-picker__graphic" aria-hidden="true">
                <VesselSvg graphic={option.graphic} label={option.label} {...SAMPLE} />
              </span>
              <strong>{option.label}</strong>
            </span>
          </label>
        ))}
      </fieldset>
    </details>
  );
}

/** SRM swatches, or an exact number, which counts once it is typed. */
function SrmFields({ picker, isNew = false }: { picker: ColourPicker; isNew?: boolean }) {
  const exact = useRef<HTMLInputElement>(null);
  return (
    <fieldset
      class="fieldset"
      onChange={(event) => {
        const number = exact.current!;
        const target = event.target as HTMLInputElement;
        // "Exact value" alone waits for its number.
        if (target.type !== "radio" || target.value !== "exact" || number.value !== "") return;
        event.stopPropagation();
        number.focus();
      }}
    >
      <legend>
        SRM
        {isNew && <small> (beer only)</small>}
        {picker.linked && (
          <small>
            {" "}
            {picker.srmOverridden ? picker.srmLabels.overridden : picker.srmLabels.inherited}
          </small>
        )}
      </legend>
      <div class="srm-swatches">
        {picker.swatches.map((swatch) => (
          <label class="srm-swatch" key={swatch.value}>
            <input
              class="sr-only"
              type="radio"
              name="srm"
              value={swatch.value}
              defaultChecked={swatch.selected}
            />
            <svg width="24" height="24" viewBox="0 0 24 24" aria-hidden="true" focusable="false">
              <rect x="1" y="1" width="22" height="22" rx="4" fill={swatch.color} />
            </svg>
            <span>{swatch.value}</span>
          </label>
        ))}
      </div>
      <div class="cluster">
        <label class="cluster">
          <input type="radio" name="srm" value="exact" defaultChecked={picker.exactSelected} />{" "}
          Exact value
        </label>
        <Field label="Exact SRM">
          <input
            ref={exact}
            name="srmExact"
            type="number"
            min="0"
            max="100"
            step="0.1"
            defaultValue={picker.srmExact}
            onInput={(event) => {
              for (const button of event.currentTarget.form!.querySelectorAll<HTMLInputElement>(
                'input[name="srm"]',
              ))
                button.checked = button.value === "exact";
            }}
          />
        </Field>
      </div>
    </fieldset>
  );
}

/** The color of a new beverage: SRM, and a display color that counts once it is picked. */
export function ColourFields({ picker }: { picker: ColourPicker }) {
  return (
    <div class="stack">
      <SrmFields picker={picker} isNew />
      <div class="cluster">
        <Toggle name="displayColorCustom" checked={picker.colourOverridden}>
          Pick a display color
        </Toggle>
        <Field label="Display color" help="Off, a beer's color matches its SRM.">
          <input
            type="color"
            name="displayColor"
            defaultValue={picker.colour}
            onInput={(event) => {
              const custom = event.currentTarget.form!.elements.namedItem("displayColorCustom");
              (custom as HTMLInputElement).checked = true;
            }}
          />
        </Field>
      </div>
    </div>
  );
}

/** The color of a saved beverage. Each part saves by itself. */
export function ColourForms({
  picker,
  action,
  updatedAt,
  ...bindings
}: FormBindings & { picker: ColourPicker; action: string; updatedAt: string }) {
  const picked = useRef<HTMLDivElement>(null);
  const resetting = useRef(false);
  // A reset button leaves with what it reset, so the focus moves to the value it brought back.
  const reset = `${picker.srmOverridden}:${picker.colourOverridden}`;
  const returnTo = useRef<string>("");
  useEffect(() => {
    if (!resetting.current) return;
    resetting.current = false;
    picked.current?.querySelector<HTMLElement>(returnTo.current)?.focus();
  }, [reset]);
  const resetForm = (label: string, field: Record<string, string>, target: string) => (
    <ActionForm
      {...bindings}
      class="cluster"
      action={action}
      fields={{ updatedAt, ...field }}
      label={label}
      submitClass="button button--secondary button--touch"
      saved={(reply) => {
        resetting.current = true;
        returnTo.current = target;
        return bindings.saved(reply);
      }}
    />
  );
  return (
    <div class="stack" ref={picked}>
      {picker.showSrm && (
        <>
          <ActionForm
            {...bindings}
            action={action}
            fields={{ updatedAt }}
            label="Save SRM"
            submitClass="button button--secondary button--touch"
            autosave
          >
            <SrmFields picker={picker} />
          </ActionForm>
          {picker.srmOverridden &&
            resetForm(
              "Reset SRM to the Brewfather value",
              { srmMode: "inherit" },
              'input[name="srm"]:checked, input[name="srmExact"]',
            )}
        </>
      )}
      <ActionForm
        {...bindings}
        action={action}
        fields={{ updatedAt }}
        label="Save color"
        submitClass="button button--secondary button--touch"
        autosave
      >
        <Field
          label="Display color"
          help={
            picker.colourOverridden ? picker.colourLabels.overridden : picker.colourLabels.inherited
          }
        >
          <input type="color" name="displayColor" defaultValue={picker.colour} />
        </Field>
      </ActionForm>
      {picker.colourOverridden &&
        resetForm(
          picker.colourResetLabel,
          picker.linked ? { displayColorMode: "inherit" } : { displayColor: "" },
          'input[name="displayColor"]',
        )}
    </div>
  );
}

/** BeerXML files may declare a legacy encoding such as ISO-8859-1. */
function decode(bytes: Uint8Array): string {
  const head = new TextDecoder("latin1").decode(bytes.subarray(0, 200));
  const declared = /^\s*<\?xml[^>]*encoding=["']([A-Za-z0-9_-]+)["']/u.exec(head)?.[1];
  try {
    return new TextDecoder(declared ?? "utf-8").decode(bytes);
  } catch {
    return new TextDecoder("utf-8").decode(bytes);
  }
}

/** A recipe file, chosen from the device or pasted as text. */
export function RecipeFileFields({ maxBytes }: { maxBytes: number }) {
  const contents = useRef<HTMLTextAreaElement>(null);
  const [status, setStatus] = useState("");
  async function read(input: HTMLInputElement) {
    const file = input.files?.[0];
    if (!file) return;
    if (file.size > maxBytes) {
      setStatus(`That file is larger than ${maxBytes / 1_048_576} MiB.`);
      input.value = "";
      return;
    }
    const text = decode(new Uint8Array(await file.arrayBuffer()));
    const area = contents.current;
    if (!area) return;
    area.value = text;
    area.dispatchEvent(new Event("input", { bubbles: true }));
    setStatus(`${file.name} is ready to import.`);
  }
  return (
    <>
      <Field label="Recipe file">
        <input
          type="file"
          accept=".json,.xml,application/json,application/xml,text/xml"
          onChange={(event) => void read(event.currentTarget)}
        />
      </Field>
      <Field label="Recipe file contents">
        <textarea ref={contents} name="recipeFile" rows={10} spellcheck={false} required />
      </Field>
      <p class="muted" aria-live="polite">
        {status}
      </p>
    </>
  );
}
