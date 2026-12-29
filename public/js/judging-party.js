const main = document.querySelector("[data-private-party]");
const prefix = "tapboard-judging:";

if (main) {
  const conceal = () => {
    main.hidden = true;
  };
  window.addEventListener("pagehide", conceal);
  window.addEventListener("pageshow", (event) => {
    if (event.persisted) {
      conceal();
      window.location.reload();
    }
  });
  const switchForm = main.querySelector("[data-switch-participant]");
  switchForm?.addEventListener("submit", () => {
    conceal();
    try {
      for (const key of Object.keys(localStorage)) {
        if (key === prefix + "profile" || key.startsWith(prefix + main.dataset.partyScope))
          localStorage.removeItem(key);
      }
    } catch {
      return;
    }
  });
  for (const node of main.querySelectorAll("[data-clear-draft]")) {
    try {
      localStorage.removeItem(prefix + node.dataset.clearDraft);
    } catch {
      break;
    }
  }
  if (main.dataset.moveFrom && main.dataset.moveTo) {
    try {
      const from = prefix + main.dataset.moveFrom;
      const to = prefix + main.dataset.moveTo;
      for (const key of Object.keys(localStorage)) {
        if (!key.startsWith(from)) continue;
        const target = to + key.slice(from.length);
        if (localStorage.getItem(target) === null)
          localStorage.setItem(target, localStorage.getItem(key));
        localStorage.removeItem(key);
      }
    } catch {
      // Leave the original draft in place if this browser's storage cannot be written.
    }
  }
  const forget = main.querySelector("[data-forget-profile]");
  if (forget) {
    forget.hidden = false;
    forget.addEventListener("click", () => {
      try {
        localStorage.removeItem(prefix + "profile");
        forget.textContent = "Saved judge profile cleared";
      } catch {
        return;
      }
    });
  }
  main.querySelector('[role="alert"]')?.focus();
}

const recovery = document.querySelector("[data-redeem]");
if (recovery) {
  const fragment = window.location.hash.slice(1);
  window.history.replaceState(null, "", window.location.pathname);
  if (/^[A-Za-z0-9_-]{43}$/.test(fragment)) {
    const field = recovery.elements.namedItem("recovery");
    field.disabled = false;
    field.value = fragment;
    recovery.submit();
  } else {
    recovery.querySelector("[data-redeem-status]").textContent =
      "Open the complete recovery link you saved after submitting.";
  }
}

const copy = document.querySelector("[data-copy-recovery]");
if (copy) {
  copy.hidden = false;
  copy.addEventListener("click", async () => {
    const field = document.querySelector("[data-recovery-link]");
    const status = document.querySelector("[data-copy-status]");
    try {
      await navigator.clipboard.writeText(field.value);
      status.textContent = "Recovery link copied.";
    } catch {
      field.focus();
      field.select();
      status.textContent = "Copy the selected recovery link manually.";
    }
  });
}

const discussion = document.querySelector("[data-discussion][data-poll]");
if (discussion?.dataset.poll) {
  let delay = 4000;
  let timer;
  let pending = false;
  let active = true;
  const status = discussion.querySelector("[data-discussion-status]");
  const comparison = discussion.querySelector("[data-discussion-comparison]");
  const poll = async () => {
    window.clearTimeout(timer);
    if (document.hidden || pending || !active) return;
    pending = true;
    try {
      const response = await fetch(discussion.dataset.poll, { cache: "no-store" });
      if (!response.ok && response.status !== 403 && response.status !== 404)
        throw new Error("Poll unavailable");
      const data = await response.json();
      if (!data.active) {
        active = false;
        status.textContent = "This discussion has ended or your access changed.";
        comparison.replaceChildren();
        discussion.querySelector("[data-consent]")?.remove();
        if (response.status === 403) window.location.reload();
        return;
      }
      delay = 4000;
      status.textContent = data.submitted + " of " + data.size + " responded";
      if (data.size !== 2) discussion.querySelector("[data-consent]")?.remove();
      else if (
        !discussion.querySelector("[data-consent]") &&
        !discussion.hasAttribute("data-admin-observer")
      ) {
        const template = document.createElement("form");
        template.method = "post";
        template.action = window.location.pathname + "/consent";
        template.dataset.consent = "";
        const round = document.createElement("input");
        round.type = "hidden";
        round.name = "round";
        round.value = data.roundId;
        const message = document.createElement("p");
        message.textContent =
          "Both judges must agree to compare scores. The host retains administrative access.";
        template.append(round, message);
        for (const [value, label] of [
          ["1", "Share my scores"],
          ["0", "Keep private"],
        ]) {
          const button = document.createElement("button");
          button.name = "share";
          button.value = value;
          button.className = "button button--secondary button--touch";
          button.textContent = label;
          template.append(button);
        }
        comparison.before(template);
      }
      const list = [];
      for (const judge of data.compared) {
        const line = document.createElement("p");
        line.textContent =
          judge.label +
          " · " +
          Object.entries(judge.scores)
            .map(([key, value]) => key + " " + value)
            .join(" · ") +
          " · " +
          judge.total +
          " / 50";
        list.push(line);
      }
      for (const item of data.tallies) {
        const line = document.createElement("p");
        line.textContent = item.label + " · " + item.count + " of " + data.size;
        list.push(line);
      }
      comparison.replaceChildren(...list);
    } catch {
      delay = Math.min(30000, delay * 2);
    } finally {
      pending = false;
      if (active && !document.hidden) timer = window.setTimeout(poll, delay);
    }
  };
  timer = window.setTimeout(poll, delay);
  document.addEventListener("visibilitychange", () => {
    if (document.hidden) window.clearTimeout(timer);
    else void poll();
  });
}
