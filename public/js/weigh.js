// Keeps the weight on a weighing page current. "Check again" does the same without JavaScript.
const EVERY_MS = 1_500;

if (document.querySelector("[data-live-reading]")) {
  let busy = false;
  window.setInterval(async () => {
    if (busy || document.hidden) return;
    busy = true;
    try {
      const response = await fetch(window.location.href, { redirect: "error", cache: "no-store" });
      if (!response.ok) return;
      const page = new DOMParser().parseFromString(await response.text(), "text/html");
      const current = document.querySelector("[data-live-reading]");
      const next = page.querySelector("[data-live-reading]");
      if (current && next && current.innerHTML !== next.innerHTML)
        current.replaceChildren(...next.childNodes);
    } catch {
      // The last weight stays; the server reads the scale itself when a button is pressed.
    } finally {
      busy = false;
    }
  }, EVERY_MS);
}
