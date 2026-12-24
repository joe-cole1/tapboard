const EVENT_NAMES = [
  "tap.updated",
  "fill.updated",
  "telemetry.updated",
  "health.updated",
  "ondeck.updated",
  "integration_status.updated",
  "display.updated",
  "tap_wars.updated",
];

const RECONNECT_MS = 1500;
// The server sends a heartbeat every 15 seconds, so this much silence means the link is gone.
const SILENCE_MS = 40_000;

function showOffline(offline) {
  const status = document.querySelector("[data-offline-status]");
  if (status) status.textContent = offline ? "Offline" : "";
}

/**
 * `position` is how current the page was when it was rendered (`data-live-position`). The server
 * then sends what changed before the page connected, or `resync` if it can't tell.
 */
export function connect(path, onEvent, onReconnect, position) {
  let source;
  let reconnectTimer;
  let silenceTimer;
  let closed = false;
  let reconnecting = false;

  function lost() {
    window.clearTimeout(silenceTimer);
    source.close();
    showOffline(true);
    if (reconnectTimer !== undefined) return;
    reconnectTimer = window.setTimeout(() => {
      reconnectTimer = undefined;
      reconnecting = true;
      open();
    }, RECONNECT_MS);
  }

  function heard() {
    window.clearTimeout(silenceTimer);
    silenceTimer = window.setTimeout(lost, SILENCE_MS);
  }

  function refresh() {
    void Promise.resolve(onReconnect()).catch(() => {
      /* The rendered page remains useful. */
    });
  }

  function open() {
    if (closed) return;
    // A reconnect refreshes everything, so only the first connection asks what was missed.
    const first = !reconnecting && position;
    const next = new EventSource(first ? `${path}?since=${encodeURIComponent(position)}` : path);
    source = next;
    heard();
    next.addEventListener("heartbeat", heard);
    next.addEventListener("resync", refresh);
    for (const name of EVENT_NAMES)
      next.addEventListener(name, (event) => {
        heard();
        onEvent(name, event);
      });
    next.addEventListener("open", () => {
      if (next !== source) return;
      heard();
      showOffline(false);
      if (!reconnecting) return;
      reconnecting = false;
      refresh();
    });
    next.addEventListener("error", () => {
      if (next === source) lost();
    });
  }

  window.addEventListener("offline", lost);
  open();
  return () => {
    closed = true;
    window.removeEventListener("offline", lost);
    source.close();
    window.clearTimeout(reconnectTimer);
    window.clearTimeout(silenceTimer);
  };
}
