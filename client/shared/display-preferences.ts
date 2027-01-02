import {
  DISPLAY_FONTS,
  DISPLAY_LAYOUT_MODES,
  DISPLAY_THEMES,
  DISPLAY_UNIT_SYSTEMS,
  isDisplayAccent,
  type DisplaySettings,
} from "../../src/shared/display/types.ts";

/** What one browser shows differently from the shared display settings. */
export type DisplayPreferences = Partial<
  Pick<
    DisplaySettings,
    "theme" | "font" | "accent" | "unitSystem" | "showServingTemperature" | "layoutMode"
  >
>;

/** Live and Simulation keep their choices apart. `preference-bootstrap.js` reads the same keys. */
export const preferencesKey = (isSimulation: boolean): string =>
  isSimulation
    ? "tapboard.v2.simulation.display-preferences.v1"
    : "tapboard.v2.display-preferences.v1";

const isOneOf = (values: readonly string[]) => (value: unknown) =>
  values.some((known) => known === value);

const RULES: Readonly<Record<string, (value: unknown) => boolean>> = {
  theme: isOneOf(DISPLAY_THEMES),
  font: isOneOf(DISPLAY_FONTS),
  accent: isDisplayAccent,
  unitSystem: isOneOf(DISPLAY_UNIT_SYSTEMS),
  showServingTemperature: (value) => typeof value === "boolean",
  layoutMode: isOneOf(DISPLAY_LAYOUT_MODES),
};

const isRecord = (value: unknown): value is Readonly<Record<string, unknown>> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

/** This browser's stored choices, or none when they are missing, blocked or damaged. */
export function readPreferences(key: string): DisplayPreferences {
  try {
    const serialized = localStorage.getItem(key);
    if (!serialized || serialized.length > 2048) return {};
    const record: unknown = JSON.parse(serialized);
    if (
      !isRecord(record) ||
      record.version !== 1 ||
      !isRecord(record.overrides) ||
      Object.keys(record).some((name) => name !== "version" && name !== "overrides")
    )
      return {};
    const chosen = Object.entries(record.overrides).filter(([, value]) => value !== null);
    if (Object.keys(record.overrides).some((name) => !Object.hasOwn(RULES, name))) return {};
    return chosen.every(([name, value]) => RULES[name]!(value))
      ? (Object.fromEntries(chosen) as DisplayPreferences)
      : {};
  } catch {
    return {};
  }
}
