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
    if (!(clear instanceof HTMLElement)) continue;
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

const livePage = document.querySelector("[data-party-refresh]");
if (livePage instanceof HTMLElement) {
  const refreshHref = livePage.dataset.partyRefresh;
  let pending = false;

  function updateFullscreenButton(root) {
    const button = root.querySelector("[data-party-fullscreen]");
    if (button instanceof HTMLElement && document.fullscreenEnabled) {
      button.hidden = false;
      button.textContent = document.fullscreenElement ? "Exit full screen" : "Full screen";
    }
  }

  async function refreshComparison() {
    if (!refreshHref || !livePage.hasAttribute("data-party-refresh") || document.hidden || pending)
      return;
    pending = true;
    try {
      const response = await fetch(refreshHref, { cache: "no-store", redirect: "manual" });
      if (response.type === "opaqueredirect") {
        window.location.reload();
        return;
      }
      if (!response.ok && response.status !== 404) return;
      const next = new DOMParser()
        .parseFromString(await response.text(), "text/html")
        .getElementById(livePage.id);
      if (!next) return;
      if (!next.hasAttribute("data-party-refresh")) livePage.removeAttribute("data-party-refresh");
      updateFullscreenButton(next);

      const opened = new Set(
        [...livePage.querySelectorAll("details[open] > summary")].map(
          (summary) => summary.textContent,
        ),
      );
      for (const detail of next.querySelectorAll("details"))
        detail.open = opened.has(detail.querySelector("summary")?.textContent);

      if (next.innerHTML !== livePage.innerHTML) {
        const focused = document.activeElement;
        if (focused instanceof HTMLElement && livePage.contains(focused)) {
          const replacement = [...next.querySelectorAll("a, button, summary")].find(
            (element) =>
              element.tagName === focused.tagName && element.textContent === focused.textContent,
          );
          livePage.replaceChildren(...next.childNodes);
          if (replacement instanceof HTMLElement) replacement.focus({ preventScroll: true });
        } else {
          livePage.replaceChildren(...next.childNodes);
        }
      }
    } catch {
      // Keep the manual refresh link available if a request fails.
    } finally {
      pending = false;
    }
  }

  updateFullscreenButton(livePage);
  document.addEventListener("fullscreenchange", () => updateFullscreenButton(livePage));
  livePage.addEventListener("click", async (event) => {
    if (!(event.target instanceof HTMLElement) || !event.target.closest("[data-party-fullscreen]"))
      return;
    try {
      if (document.fullscreenElement) await document.exitFullscreen();
      else await document.documentElement.requestFullscreen();
    } catch {
      // The presentation is also usable in the browser window.
    }
  });

  window.setInterval(() => void refreshComparison(), 5000);
  document.addEventListener("visibilitychange", () => void refreshComparison());
}
