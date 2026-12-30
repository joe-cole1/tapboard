// Runs before the module entry so it can also recover when that entry fails to load.
const reloadKey = "tapboard:public-reload";
let reloading = false;
function reload() {
  if (reloading) return;
  try {
    const now = Date.now();
    if (now - Number(window.sessionStorage.getItem(reloadKey)) < 30_000) return;
    window.sessionStorage.setItem(reloadKey, String(now));
  } catch {
    // A new document could not enforce the loop guard in this browser.
    return;
  }
  reloading = true;
  window.location.reload();
}
window.addEventListener("tapboard:reload", reload);
window.addEventListener("vite:preloadError", (event) => {
  event.preventDefault();
  reload();
});
window.addEventListener(
  "error",
  (event) => {
    const script = event.target;
    if (
      script?.tagName === "SCRIPT" &&
      (script.dataset.publicEntry !== undefined || script.dataset.adminEntry !== undefined)
    )
      reload();
  },
  true,
);
