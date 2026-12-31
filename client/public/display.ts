import { useLayoutEffect, useState } from "preact/hooks";
import type { PublicDisplayDefaultsView } from "../../src/shared/web/dashboard.ts";
import { preferencesKey, readPreferences } from "../shared/display-preferences.ts";

const KEY = preferencesKey(document.documentElement.dataset.workspaceEnabled === "true");

/** Gives the page the look of `display`: the attributes its styles read, and its stylesheet. */
export function applyDisplay(
  display: PublicDisplayDefaultsView,
  shared: PublicDisplayDefaultsView,
): void {
  const { dataset } = document.documentElement;
  for (const field of [
    "theme",
    "font",
    "accent",
    "unitSystem",
    "showServingTemperature",
    "layoutMode",
    "remainingMode",
  ] as const) {
    dataset[field] = String(display[field]);
    dataset["shared" + field[0]!.toUpperCase() + field.slice(1)] = String(shared[field]);
  }
  dataset.displayRevision = String(shared.revision);
  const link = document.querySelector<HTMLLinkElement>("[data-display-stylesheet]");
  if (!link) return;
  const href = new URL(link.href);
  for (const field of ["theme", "accent", "font"] as const)
    href.searchParams.set(field, display[field]);
  if (href.href !== link.href) link.href = href.href;
}

export function useDisplay(shared: PublicDisplayDefaultsView): PublicDisplayDefaultsView {
  const [local, setLocal] = useState(() => readPreferences(KEY));
  const display = { ...shared, ...local };
  useLayoutEffect(() => {
    const update = (event: StorageEvent) => {
      if (event.key === KEY || event.key === null) setLocal(readPreferences(KEY));
    };
    window.addEventListener("storage", update);
    return () => window.removeEventListener("storage", update);
  }, []);
  useLayoutEffect(() => applyDisplay(display, shared), [shared, local, display]);
  return display;
}
