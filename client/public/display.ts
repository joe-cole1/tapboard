import { useLayoutEffect, useState } from "preact/hooks";
import {
  DISPLAY_FONTS,
  DISPLAY_LAYOUT_MODES,
  DISPLAY_THEMES,
  DISPLAY_UNIT_SYSTEMS,
  isDisplayAccent,
} from "../../src/shared/display/types.ts";
import type { PublicDisplayDefaultsView } from "../../src/shared/web/dashboard.ts";

const KEY =
  document.documentElement.dataset.workspaceEnabled === "true"
    ? "tapboard.v2.simulation.display-preferences.v1"
    : "tapboard.v2.display-preferences.v1";

function preferences(): Partial<PublicDisplayDefaultsView> {
  try {
    const serialized = localStorage.getItem(KEY);
    if (!serialized || serialized.length > 2048) return {};
    const record: unknown = JSON.parse(serialized);
    if (
      typeof record !== "object" ||
      record === null ||
      !("version" in record) ||
      record.version !== 1 ||
      !("overrides" in record) ||
      typeof record.overrides !== "object" ||
      record.overrides === null ||
      Array.isArray(record.overrides) ||
      Object.keys(record).some((key) => key !== "version" && key !== "overrides")
    )
      return {};
    const valid: Partial<PublicDisplayDefaultsView> = {};
    for (const [name, value] of Object.entries(
      record.overrides as Readonly<Record<string, unknown>>,
    )) {
      const recognized =
        name === "theme"
          ? DISPLAY_THEMES.some((theme) => theme === value)
          : name === "font"
            ? DISPLAY_FONTS.some((font) => font === value)
            : name === "accent"
              ? isDisplayAccent(value)
              : name === "layoutMode"
                ? DISPLAY_LAYOUT_MODES.some((layout) => layout === value)
                : name === "unitSystem"
                  ? DISPLAY_UNIT_SYSTEMS.some((units) => units === value)
                  : name === "showServingTemperature" && typeof value === "boolean";
      if (
        !recognized &&
        !(
          value === null &&
          [
            "theme",
            "font",
            "accent",
            "layoutMode",
            "unitSystem",
            "showServingTemperature",
          ].includes(name)
        )
      )
        return {};
      if (value !== null) Object.assign(valid, { [name]: value });
    }
    return valid;
  } catch {
    return {};
  }
}

export function useDisplay(shared: PublicDisplayDefaultsView): PublicDisplayDefaultsView {
  const [local, setLocal] = useState(preferences);
  const display = { ...shared, ...local };
  useLayoutEffect(() => {
    const update = (event: StorageEvent) => {
      if (event.key === KEY || event.key === null) setLocal(preferences());
    };
    window.addEventListener("storage", update);
    return () => window.removeEventListener("storage", update);
  }, []);
  useLayoutEffect(() => {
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
  }, [shared, local, display]);
  return display;
}
