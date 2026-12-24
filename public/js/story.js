import { connect } from "/assets/js/sse.js";
import "/assets/js/display-preferences.js";

const root = document.querySelector("[data-story]");
const tapId = root?.dataset.tapId;

if (root && tapId) {
  const reload = () => window.location.reload();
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
