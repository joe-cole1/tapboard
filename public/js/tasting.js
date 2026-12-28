const setup = document.querySelector(".taste-setup");
const picker = document.querySelector(".tasting-style-picker form");
if (setup && picker) {
  picker.addEventListener("submit", () => {
    picker.elements.showRecipe.value = setup.elements.recipe.checked ? "1" : "0";
    if (picker.elements.showStyle)
      picker.elements.showStyle.value = setup.elements.style.checked ? "1" : "0";
    picker.elements.public.value = setup.querySelector('input[type="checkbox"][name="public"]')
      .checked
      ? "1"
      : "0";
  });
}

const form = document.querySelector(".taste-form");
if (form) {
  const status = form.querySelector("[data-tasting-status]");
  form.addEventListener("submit", (event) => {
    status.textContent =
      event.submitter?.name === "editStyle" ? "Updating style guidance…" : "Saving tasting…";
  });
  window.addEventListener("pageshow", () => {
    status.textContent = "";
  });
  const phone = matchMedia("(max-width: 59.99rem)");
  function sizeReasons() {
    for (const detail of form.querySelectorAll(".taste-why")) {
      detail.open = !(phone.matches && form.dataset.fold === "true");
      detail.classList.toggle("taste-why--fold", phone.matches && form.dataset.fold === "true");
    }
  }
  sizeReasons();
  phone.addEventListener("change", sizeReasons);
  for (const axis of form.querySelectorAll(".taste-axis")) {
    const clear = axis.querySelector("[data-clear]");
    function update() {
      clear.hidden = !axis.querySelector(":checked");
    }
    axis.addEventListener("change", update);
    clear.addEventListener("click", () => {
      const picked = axis.querySelector(":checked");
      if (picked) {
        picked.checked = false;
        picked.focus();
      }
      update();
    });
    update();
  }
  const group = form.querySelector(".taste-words");
  const chips = [...group.querySelectorAll('input[name^="word_"]')];
  const none = form.elements.none;
  const order = form.elements.order;
  const hint = group.querySelector("[data-hint]");
  const initial = hint.textContent;
  const word = (c) => c.name.slice(5);
  let picked = order.value.split(",").filter(Boolean);
  function sync() {
    const checked = chips.filter((c) => c.checked).map(word);
    picked = [...new Set([...picked.filter((w) => checked.includes(w)), ...checked])];
    order.value = picked.slice(0, 3).join(",");
    for (const c of chips)
      c.nextElementSibling.textContent = c.checked ? String(picked.indexOf(word(c)) + 1) : "";
    hint.textContent =
      picked.length > 3
        ? `Too many words chosen (${picked.length} of 3). Tap one to remove it.`
        : picked.length === 3
          ? "That’s three. Tap one again to remove it."
          : picked.length || none.checked
            ? "Pick up to three, strongest first."
            : initial;
  }
  group.addEventListener("change", (e) => {
    const c = e.target;
    if (c === none && none.checked) for (const chip of chips) chip.checked = false;
    if (chips.includes(c) && c.checked) {
      if (picked.length >= 3) c.checked = false;
      else none.checked = false;
    }
    sync();
  });
  sync();
  const filter = group.querySelector("[data-filter]");
  filter.hidden = false;
  filter.addEventListener("input", (e) => {
    for (const c of group.querySelectorAll("details input[type=checkbox]"))
      c.parentElement.hidden = !c.checked && !word(c).includes(e.target.value.toLowerCase().trim());
  });
  form.querySelector('[role="alert"]')?.focus();
}
