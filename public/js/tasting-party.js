const count = document.querySelector("[data-party-status]");
if (count instanceof HTMLElement) {
  const url = count.dataset.partyStatus;
  const closed = document.querySelector("[data-party-closed]");
  let pending = false;
  let active = true;
  async function refresh() {
    if (!url || pending || !active || document.hidden) return;
    pending = true;
    try {
      const response = await fetch(url, { cache: "no-store" });
      if (response.status === 401 || response.status === 404) active = false;
      if (!response.ok) return;
      const status = await response.json();
      const nextCount = String(status.count);
      if (count.textContent !== nextCount) count.textContent = nextCount;
      if (!status.open) {
        active = false;
        if (closed instanceof HTMLElement) closed.hidden = false;
        document.querySelectorAll("[data-party-open]").forEach((element) => {
          if (element instanceof HTMLElement) element.hidden = true;
        });
      }
    } catch {
      // The refresh link and ordinary forms remain available.
    } finally {
      pending = false;
    }
  }
  window.setInterval(() => {
    if (active) void refresh();
  }, 5000);
  document.addEventListener("visibilitychange", () => void refresh());
}

const partyPage = document.querySelector(".party-page");
const partyForm = partyPage?.querySelector(".taste-form");
if (partyPage instanceof HTMLElement && partyForm instanceof HTMLFormElement) {
  partyPage.dataset.partyJs = "true";
  for (const axis of partyForm.querySelectorAll(".taste-axis")) {
    const clear = axis.querySelector("[data-clear]");
    const skip = axis.querySelector('input[type="radio"][value="clear"]');
    if (!(clear instanceof HTMLButtonElement)) continue;
    const update = () => {
      clear.hidden = !axis.querySelector(".taste-choice :checked");
    };
    axis.addEventListener("change", update);
    clear.addEventListener("click", () => {
      const picked = axis.querySelector(".taste-choice :checked");
      if (skip instanceof HTMLInputElement) skip.checked = true;
      else if (picked instanceof HTMLInputElement) picked.checked = false;
      if (picked instanceof HTMLElement) picked.focus();
      update();
    });
    update();
  }
  const group = partyForm.querySelector(".taste-words");
  if (group instanceof HTMLElement) {
    const chips = [...group.querySelectorAll('input[name^="word_"]')];
    const none = partyForm.elements.namedItem("none");
    const hint = group.querySelector("[data-hint]");
    const initial = hint?.textContent ?? "";
    const word = (input) => input.name.slice(5);
    const sync = () => {
      const checkedCount = chips.filter((chip) => chip.checked).length;
      if (!hint) return;
      hint.textContent =
        checkedCount > 3
          ? `Too many words chosen (${checkedCount} of 3). Tap one to remove it.`
          : checkedCount === 3
            ? "That’s three. Tap one again to remove it."
            : initial;
    };
    group.addEventListener("change", (event) => {
      const target = event.target;
      if (!(target instanceof HTMLInputElement)) return;
      if (target === none && none.checked) {
        for (const chip of chips) chip.checked = false;
      }
      if (chips.includes(target) && target.checked) {
        const checkedCount = chips.filter((chip) => chip.checked).length;
        if (checkedCount > 3) target.checked = false;
        else if (none instanceof HTMLInputElement) none.checked = false;
      }
      sync();
    });
    sync();
    const filter = group.querySelector("[data-filter]");
    if (filter instanceof HTMLElement) {
      filter.hidden = false;
      filter.addEventListener("input", (event) => {
        const query =
          event.target instanceof HTMLInputElement ? event.target.value.toLowerCase().trim() : "";
        for (const input of group.querySelectorAll("details input[type=checkbox]")) {
          if (input instanceof HTMLInputElement && input.parentElement) {
            input.parentElement.hidden = !input.checked && !word(input).includes(query);
          }
        }
      });
    }
  }
  const alert = partyForm.querySelector('[role="alert"]');
  if (alert instanceof HTMLElement) alert.focus();
}
