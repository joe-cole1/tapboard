import { connect } from "/assets/js/sse.js";
import "/assets/js/display-preferences.js";

const root = document.querySelector("[data-story]");
const tapId = root?.dataset.tapId;

// A live update loads the page again, and that is nobody touching it, so the time goes along.
const TOUCHED_KEY = "tapboard:story-touched";
let touched = Date.now();
try {
  touched = Number(window.sessionStorage.getItem(TOUCHED_KEY)) || touched;
  window.sessionStorage.removeItem(TOUCHED_KEY);
} catch {
  // Without storage, every load counts as a touch.
}

if (root && tapId) {
  const reload = () => {
    try {
      window.sessionStorage.setItem(TOUCHED_KEY, String(touched));
    } catch {
      // The page still has to show what changed.
    }
    window.location.reload();
  };
  connect(
    root.dataset.ssePath || "/api/public/events",
    (name, event) => {
      if (name === "display.updated") {
        reload();
        return;
      }
      if (name === "fill.updated" && !root.dataset.ssePath?.includes("/api/admin/")) return;
      if (name !== "tap.updated" && name !== "fill.updated") return;
      try {
        const data = JSON.parse(event.data);
        if (data && typeof data === "object" && data.tapId === tapId) reload();
      } catch {
        // Ephemeral malformed frames are ignored; the next reconnect is authoritative.
      }
    },
    reload,
    root.dataset.livePosition,
  );

  // A reading grows old without any event. Only the Admin view shows the fill, and so a status.
  const status = document.querySelector("[data-story-status]");
  const refreshStatus = async () => {
    try {
      const response = await fetch(`/api/public/taps/${encodeURIComponent(tapId)}/story`);
      if (!response.ok) return;
      const message = (await response.json()).currentFill.statusMessage ?? "";
      if (message === status.textContent) return;
      // The server decides what the page shows beside a status, so only its wording changes here.
      if (message === "" || status.textContent === "") reload();
      else status.textContent = message;
    } catch {
      // The header already says when the server cannot be reached.
    }
  };
  if (status) window.setInterval(refreshStatus, 60_000);
}

// Each tap on a button counts, so the next guest at the same screen can rate too.
const rating = document.querySelector("[data-story-rating]");
rating?.addEventListener("submit", async (event) => {
  event.preventDefault();
  const buttons = [...rating.querySelectorAll("button")];
  const pressed = event.submitter ?? buttons[0];
  const answer = rating.querySelector("[data-rating-status]");
  for (const button of buttons) button.disabled = true;
  let counted = false;
  try {
    const response = await fetch(rating.action, {
      method: "POST",
      headers: {
        accept: "application/json",
        "content-type": "application/x-www-form-urlencoded; charset=utf-8",
      },
      body: new URLSearchParams({ rating: pressed.value }).toString(),
    });
    counted = response.ok;
    const { likes } = counted ? await response.json() : {};
    if (likes) {
      rating.querySelector("[data-rating-likes-text]").textContent = likes;
      rating.querySelector("[data-rating-likes]").hidden = false;
    }
  } catch {
    // The words below say so.
  }
  answer.textContent = counted ? "Thanks!" : "That could not be counted.";
  window.setTimeout(() => {
    answer.textContent = "";
    for (const button of buttons) button.disabled = false;
    pressed.focus({ preventScroll: true });
  }, 1000);
});

// The screen above the taps goes back to the dashboard once nobody reads the Story any more.
if (document.querySelector("[data-returns-to-dashboard]")) {
  const RETURN_AFTER_MS = 2 * 60_000;
  const opened = Date.now();
  const touch = (event) => {
    // The browser scrolls by itself to where the page was before it loaded again.
    if (event?.type === "scroll" && Date.now() - opened < 1000) return;
    touched = Date.now();
  };
  // Coming back to the page counts too: a phone may have been locked for longer than that.
  const touches = [
    "pointerdown",
    "wheel",
    "touchmove",
    "scroll",
    "keydown",
    "focusin",
    "visibilitychange",
  ];
  for (const type of touches)
    document.addEventListener(type, touch, { capture: true, passive: true });
  window.setInterval(async () => {
    if (document.hidden || Date.now() - touched < RETURN_AFTER_MS) return;
    try {
      // Without an answer the screen would be left with the browser's own error page.
      const response = await fetch("/healthz", { cache: "no-store" });
      if (response.ok && Date.now() - touched >= RETURN_AFTER_MS) window.location.replace("/");
    } catch {
      // It tries again in a few seconds.
    }
  }, 5000);
}
