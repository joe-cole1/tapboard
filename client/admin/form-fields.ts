export type FieldControl = HTMLInputElement | HTMLSelectElement | HTMLTextAreaElement;

/** What a field shows once the server's copy changes: an edit stays, an untouched field follows. */
export function mergeField(
  synced: string,
  server: string,
  value: string,
): { value: string; conflict: boolean } {
  if (value === synced) return { value: server, conflict: false };
  return { value, conflict: server !== synced && server !== value };
}

const isCheckbox = (control: FieldControl): boolean => control.type === "checkbox";

/** The radio buttons that share one name, or nothing for any other control. */
function radioGroup(control: FieldControl): readonly HTMLInputElement[] {
  if (control.type !== "radio" || control.form === null) return [];
  return Array.from(control.form.elements).filter(
    (element): element is HTMLInputElement =>
      element instanceof HTMLInputElement &&
      element.type === "radio" &&
      element.name === control.name,
  );
}

/** The form's named fields. A group of radio buttons is one field, held by its first button. */
export function fieldControls(form: HTMLFormElement): Map<string, FieldControl> {
  const controls = new Map<string, FieldControl>();
  for (const element of Array.from(form.elements)) {
    if (
      !(
        element instanceof HTMLInputElement ||
        element instanceof HTMLSelectElement ||
        element instanceof HTMLTextAreaElement
      ) ||
      element.name === "" ||
      element.type === "hidden"
    )
      continue;
    if (element.type !== "radio" || !controls.has(element.name))
      controls.set(element.name, element);
  }
  return controls;
}

/**
 * A password, a key, or an address that works like one. It never waits in memory across a lock, so
 * whoever opens the page next can't send or read it.
 */
export const isSecret = (control: FieldControl): boolean =>
  control.type === "password" || control.dataset.secret !== undefined;

export function readField(control: FieldControl): string {
  if (isCheckbox(control)) return (control as HTMLInputElement).checked ? "true" : "";
  if (control.type === "radio")
    return radioGroup(control).find((button) => button.checked)?.value ?? "";
  return control.value;
}

export function writeField(control: FieldControl, value: string): void {
  if (isCheckbox(control)) (control as HTMLInputElement).checked = value === "true";
  else if (control.type === "radio")
    for (const button of radioGroup(control)) button.checked = button.value === value;
  else control.value = value;
}

/** The value the page rendered, which stays readable while the operator edits. */
export function serverField(control: FieldControl): string {
  if (isCheckbox(control)) return (control as HTMLInputElement).defaultChecked ? "true" : "";
  if (control.type === "radio")
    return radioGroup(control).find((button) => button.defaultChecked)?.value ?? "";
  // In the browser's own spelling, or an untouched field would read as an edit.
  if (control.type === "color") return (control as HTMLInputElement).defaultValue.toLowerCase();
  if (!(control instanceof HTMLSelectElement)) return control.defaultValue.replace(/\r\n?/gu, "\n");
  const options = Array.from(control.options);
  return (options.find((option) => option.defaultSelected) ?? options[0])?.value ?? "";
}

/** What a submitted form carried for one field. */
export function submittedField(
  control: FieldControl,
  fields: Readonly<Record<string, string>>,
): string {
  const value = fields[control.name];
  if (isCheckbox(control)) return value === control.value ? "true" : "";
  return value ?? "";
}

/** The label's own words, without the options or value inside it. */
export function fieldLabel(control: FieldControl): string {
  const label =
    control.type === "radio"
      ? control.closest("fieldset")?.querySelector("legend")
      : control.labels?.[0];
  const words = label?.firstChild ?? label;
  return words?.textContent?.trim() || label?.textContent?.trim() || control.name;
}

/** The server's value in the words the control shows. */
export function serverFieldText(control: FieldControl): string {
  const value = serverField(control);
  if (isCheckbox(control)) return value === "true" ? "on" : "off";
  if (control.type === "radio")
    return (
      radioGroup(control)
        .find((button) => button.value === value)
        ?.labels?.[0]?.textContent?.trim() ?? value
    );
  if (!(control instanceof HTMLSelectElement)) return value;
  return Array.from(control.options).find((option) => option.value === value)?.text ?? value;
}

/**
 * Keeps each row of a form in its place when another device changes the list, so an edit stays
 * beside what it was made for. `same` says which saved row is which, the surest way first. A row
 * that is new here goes where its name was typed, or else to the first place that holds nothing.
 */
export function arrangeRows<Row>(
  before: readonly (Row | undefined)[],
  rows: readonly Row[],
  {
    max,
    same,
    nameOf,
    typed,
  }: {
    max: number;
    same: readonly ((row: Row, before: Row) => boolean)[];
    nameOf: (row: Row) => string;
    /** The name that a place's control holds now. */
    typed: (place: number) => string;
  },
): (Row | undefined)[] {
  const places = Array.from({ length: max }, (): Row | undefined => undefined);
  const left = new Set(rows);
  const place = (fits: (row: Row, index: number) => boolean) => {
    for (const row of left) {
      const index = places.findIndex((taken, at) => taken === undefined && fits(row, at));
      if (index < 0) continue;
      places[index] = row;
      left.delete(row);
    }
  };
  for (const isSame of same)
    place((row, index) => {
      const known = before[index];
      return known !== undefined && isSame(row, known);
    });
  place((row, index) => typed(index).trim() === nameOf(row));
  place((_, index) => typed(index).trim() === "");
  place(() => true);
  return places.slice(0, places.findLastIndex((row) => row !== undefined) + 1);
}
