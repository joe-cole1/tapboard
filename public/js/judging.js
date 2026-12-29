const prefix = "tapboard-judging:";
const profileKey = prefix + "profile";
const isProfile = (name) =>
  ["displayName", "realName", "bjcpId", "email", "judgeStatus", "otherCredentials"].includes(
    name,
  ) || name.startsWith("qualification.");

function readSaved(key) {
  try {
    return JSON.parse(localStorage.getItem(key) || "{}");
  } catch {
    return {};
  }
}

function save(key, data) {
  try {
    localStorage.setItem(key, JSON.stringify(data));
  } catch {
    return;
  }
}

function clear(key) {
  try {
    localStorage.removeItem(key);
  } catch {
    return;
  }
}

function fields(form) {
  return Array.from(form.elements).filter(
    (node) =>
      node.name &&
      (["text", "email", "textarea", "checkbox", "select-one"].includes(node.type) ||
        node.name === "submissionId"),
  );
}

function assign(form, values) {
  for (const node of fields(form)) {
    if (!Object.hasOwn(values, node.name)) continue;
    if (node.type === "checkbox") node.checked = values[node.name] === node.value;
    else node.value = values[node.name];
  }
}

function uuid() {
  const bytes = window.crypto.getRandomValues(new Uint8Array(16));
  bytes[6] = (bytes[6] & 15) | 64;
  bytes[8] = (bytes[8] & 63) | 128;
  const hex = Array.from(bytes, (byte) => byte.toString(16).padStart(2, "0")).join("");
  return [
    hex.slice(0, 8),
    hex.slice(8, 12),
    hex.slice(12, 16),
    hex.slice(16, 20),
    hex.slice(20),
  ].join("-");
}

for (const form of document.querySelectorAll("[data-judging-form], [data-party-draft]")) {
  const key = prefix + form.dataset.draft;
  const draftFields = form.matches("[data-party-draft]")
    ? () =>
        Array.from(form.elements).filter(
          (node) => node.name && ["hidden", "radio", "checkbox"].includes(node.type),
        )
    : () => fields(form);
  const remember = form.elements.namedItem("remember");
  const savedProfile = readSaved(profileKey);
  if (remember && Object.keys(savedProfile).length) {
    assign(form, savedProfile);
    remember.checked = true;
  }
  const draft = readSaved(key);
  if (form.matches("[data-party-draft]")) {
    for (const node of draftFields()) {
      if (node.type === "hidden" && typeof draft[node.name] === "string")
        node.value = draft[node.name];
      if (node.type === "radio" || node.type === "checkbox") {
        if (Array.isArray(draft[node.name])) node.checked = draft[node.name].includes(node.value);
      }
    }
  } else assign(form, draft);
  const requestId = form.elements.namedItem("submissionId") || form.elements.namedItem("id");
  if (requestId && Object.keys(draft).length === 0) requestId.value = uuid();
  const status = form.querySelector("[data-judging-status]");
  const progress = form.querySelector("[data-progress]");
  const inputs = [...form.querySelectorAll("[data-score]")];
  const dialog = form.querySelector("[data-judging-review]");
  const review = form.querySelector("[data-review]");
  const bands = [...form.querySelectorAll("[data-band]")];
  for (const category of form.querySelectorAll("[data-category]")) {
    const select = category.querySelector("[data-score]");
    const scale = category.querySelector("[data-scale]");
    const output = category.querySelector("[data-score-value]");
    const fallback = category.querySelector("[data-score-fallback]");
    const controls = category.querySelector("[data-score-interface]");
    const clearScore = category.querySelector("[data-clear-score]");

    function update(value) {
      select.value = value;
      const unanswered = value === "";
      scale.value = unanswered ? "0" : value;
      output.textContent = unanswered
        ? "Unanswered · " + scale.max + " points possible"
        : value + " / " + scale.max;
      scale.setAttribute(
        "aria-valuetext",
        unanswered ? "Unanswered" : value + " out of " + scale.max,
      );
      scale.setCustomValidity(unanswered ? "Choose a whole-point score." : "");
      clearScore.hidden = unanswered;
      category.toggleAttribute("data-unanswered", unanswered);
    }

    scale.addEventListener("input", () => update(scale.value));
    // A tap or keyboard action at the current endpoint can choose an explicit zero
    // even when the numeric position did not move.
    scale.addEventListener("pointerup", () => {
      if (select.value === "") {
        update(scale.value);
        persist();
      }
    });
    scale.addEventListener("keyup", (event) => {
      if (
        select.value === "" &&
        [
          "Home",
          "End",
          "ArrowLeft",
          "ArrowRight",
          "ArrowUp",
          "ArrowDown",
          "PageUp",
          "PageDown",
        ].includes(event.key)
      ) {
        update(scale.value);
        persist();
      }
    });
    for (const button of category.querySelectorAll("[data-step]")) {
      button.addEventListener("click", () => {
        update(
          String(
            Math.max(
              0,
              Math.min(Number(scale.max), Number(scale.value) + Number(button.dataset.step)),
            ),
          ),
        );
        persist();
      });
    }
    clearScore.addEventListener("click", () => {
      update("");
      scale.focus();
      persist();
    });
    update(select.value);
    select.required = false;
    fallback.hidden = true;
    controls.hidden = false;
  }
  const selectedBand = (total) =>
    bands.find((node) => total >= Number(node.dataset.band))?.textContent ?? "";
  function updateProgress() {
    if (!progress) return;
    const answered = inputs.filter((input) => input.value !== "");
    const total = answered.reduce((sum, input) => sum + Number(input.value), 0);
    progress.textContent =
      total +
      " / 50 · " +
      answered.length +
      " of " +
      inputs.length +
      " scored" +
      (answered.length === inputs.length ? " · " + selectedBand(total) : "");
  }
  function persist() {
    const values = {};
    for (const node of draftFields()) {
      if (
        form.matches("[data-party-draft]") &&
        (node.type === "checkbox" || node.type === "radio")
      ) {
        values[node.name] ??= [];
        if (node.checked) values[node.name].push(node.value);
      } else values[node.name] = node.type === "checkbox" && !node.checked ? "" : node.value;
    }
    save(key, values);
    if (remember?.checked)
      save(
        profileKey,
        Object.fromEntries(Object.entries(values).filter(([name]) => isProfile(name))),
      );
    else if (remember) clear(profileKey);
    updateProgress();
  }
  form.addEventListener("input", persist);
  form.addEventListener("change", persist);
  form.addEventListener("submit", persist);
  if (dialog && review) {
    review.hidden = false;
    review.addEventListener("click", () => {
      if (!form.reportValidity()) return;
      const scores = dialog.querySelector("[data-review-scores]");
      scores.replaceChildren();
      for (const input of inputs) {
        const label = document.createElement("dt");
        const value = document.createElement("dd");
        label.textContent = input.closest("fieldset").querySelector("legend").textContent;
        value.textContent = input.selectedOptions[0].textContent;
        scores.append(label, value);
      }
      const total = inputs.reduce((sum, input) => sum + Number(input.value), 0);
      const courtesy = Number(form.dataset.courtesy);
      dialog.querySelector("[data-review-warning]").textContent =
        "Total " +
        total +
        " / 50 · " +
        selectedBand(total) +
        (total < courtesy ? ". The BJCP courtesy minimum is " + courtesy + "." : ".");
      dialog.showModal();
    });
    dialog.querySelector("[data-review-close]").addEventListener("click", () => dialog.close());
  }
  const clearProfile = form.querySelector("[data-clear-profile]");
  if (clearProfile) {
    clearProfile.hidden = false;
    clearProfile.addEventListener("click", () => {
      clear(profileKey);
      if (remember) remember.checked = false;
      clearProfile.textContent = "Saved judge profile cleared";
    });
  }
  if (status) {
    window.addEventListener("offline", () => {
      persist();
      status.hidden = false;
      status.textContent = "Connection lost. Your draft is saved on this device.";
    });
    window.addEventListener("online", () => {
      status.hidden = false;
      status.textContent = "Connection restored. Submit again when ready.";
    });
  }
  updateProgress();
}

for (const node of document.querySelectorAll("[data-clear-draft]"))
  clear(prefix + node.dataset.clearDraft);
