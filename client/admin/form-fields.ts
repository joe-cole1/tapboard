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

const isChoice = (control: FieldControl): control is HTMLInputElement =>
  control.type === "checkbox" || control.type === "radio";

/** The form's named fields. Each radio button is its own field, on or off. */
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
    controls.set(
      element.type === "radio" ? `${element.name}=${element.value}` : element.name,
      element,
    );
  }
  return controls;
}

export function readField(control: FieldControl): string {
  return isChoice(control) ? (control.checked ? "true" : "") : control.value;
}

export function writeField(control: FieldControl, value: string): void {
  if (isChoice(control)) control.checked = value === "true";
  else control.value = value;
}

/** The value the page rendered, which stays readable while the operator edits. */
export function serverField(control: FieldControl): string {
  if (isChoice(control)) return control.defaultChecked ? "true" : "";
  if (!(control instanceof HTMLSelectElement)) return control.defaultValue;
  const options = Array.from(control.options);
  return (options.find((option) => option.defaultSelected) ?? options[0])?.value ?? "";
}

/** What a submitted form carried for one field. */
export function submittedField(
  control: FieldControl,
  fields: Readonly<Record<string, string>>,
): string {
  if (isChoice(control)) return fields[control.name] === control.value ? "true" : "";
  return fields[control.name] ?? "";
}

/** The label's own words, without the options or value inside it. */
export function fieldLabel(control: FieldControl): string {
  return control.labels?.[0]?.firstChild?.textContent?.trim() || control.name;
}

/** The server's value in the words the control shows. */
export function serverFieldText(control: FieldControl): string {
  const value = serverField(control);
  if (!(control instanceof HTMLSelectElement)) return value;
  return Array.from(control.options).find((option) => option.value === value)?.text ?? value;
}
