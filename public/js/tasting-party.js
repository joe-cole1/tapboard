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
