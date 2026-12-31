// A form with previews: updates them while you type. The Preview button does the same without
// JavaScript, and this asks the server for exactly that page.
const form = document.querySelector("[data-preview-form]");
const PAUSE_MS = 400;

/** Whether a field no longer holds what the page was sent with. */
const isEdited = (field) => {
  if (field instanceof HTMLSelectElement) {
    const sent = [...field.options].findIndex(({ defaultSelected }) => defaultSelected);
    return field.selectedIndex !== Math.max(sent, 0);
  }
  if (field.type === "checkbox" || field.type === "radio")
    return field.checked !== field.defaultChecked;
  return "defaultValue" in field && field.value !== field.defaultValue;
};

if (form instanceof HTMLFormElement) {
  let timer;
  let request;

  const preview = async () => {
    request?.abort();
    request = new AbortController();
    try {
      const response = await fetch(form.dataset.previewAction, {
        method: "POST",
        // Named here because the browser's own spelling of it isn't accepted for Admin forms.
        headers: { "content-type": "application/x-www-form-urlencoded" },
        body: new URLSearchParams(new FormData(form)).toString(),
        redirect: "error",
        signal: request.signal,
      });
      if (!response.ok) return;
      const page = new DOMParser().parseFromString(await response.text(), "text/html");
      for (const current of form.querySelectorAll("[data-preview-live]")) {
        const next = page.getElementById(current.id);
        // Never replaces what the operator is using, such as the answer about a job another connection has.
        if (next === null || current.contains(document.activeElement)) continue;
        current.replaceChildren(...next.childNodes);
      }
      // The JSON view follows the form until someone types in it.
      const json = document.getElementById("mapping-json");
      const nextJson = page.getElementById("mapping-json");
      if (json && nextJson && json.value === json.defaultValue && nextJson.value !== "")
        json.value = json.defaultValue = nextJson.value;
    } catch {
      // The previews stay as they are; saving still checks everything.
    }
  };

  form.addEventListener("input", () => {
    window.clearTimeout(timer);
    timer = window.setTimeout(preview, PAUSE_MS);
  });
  form.addEventListener("submit", () => {
    window.clearTimeout(timer);
    request?.abort();
  });
  // What was changed before this script loaded sent no event that it could hear.
  if ([...form.elements].some(isEdited)) void preview();
}
