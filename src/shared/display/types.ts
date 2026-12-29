export const DISPLAY_THEMES = [
  "modern_dark",
  "warm_pub",
  "cyberpunk",
  "light_minimal",
  "auto",
  "chalkboard",
  "hop_garden",
  "copper_kettle",
  "steampunk",
  "monochrome",
] as const;
export const DISPLAY_FONTS = [
  "system",
  "outfit",
  "inter",
  "roboto",
  "fredoka",
  "montserrat",
  "barlow_condensed",
  "bree_serif",
  "bungee",
  "rye",
  "special_elite",
] as const;
/** "theme" uses the selected theme's own accent colour. */
export const DISPLAY_ACCENTS = [
  "theme",
  "amber",
  "sky",
  "rose",
  "cyan",
  "tan",
  "orange",
  "blue",
] as const;
export const DISPLAY_UNIT_SYSTEMS = ["us", "metric"] as const;
export const DISPLAY_LAYOUT_MODES = ["scroll", "rotation"] as const;
export const TAP_CARD_REMAINING_MODES = ["percent", "pints", "pours", "volume"] as const;

export type DisplayTheme = (typeof DISPLAY_THEMES)[number];
export type DisplayFont = (typeof DISPLAY_FONTS)[number];
/** Named accents plus the strict, canonical lowercase custom hex contract. */
export type DisplayCustomAccent = `#${string}`;
export type DisplayAccent = (typeof DISPLAY_ACCENTS)[number] | DisplayCustomAccent;
export type DisplayUnitSystem = (typeof DISPLAY_UNIT_SYSTEMS)[number];
export type DisplayLayoutMode = (typeof DISPLAY_LAYOUT_MODES)[number];
export type TapCardRemainingMode = (typeof TAP_CARD_REMAINING_MODES)[number];

export interface DisplaySettings {
  readonly revision: number;
  readonly tapboardName: string;
  readonly theme: DisplayTheme;
  readonly font: DisplayFont;
  readonly accent: DisplayAccent;
  readonly unitSystem: DisplayUnitSystem;
  readonly showServingTemperature: boolean;
  readonly layoutMode: DisplayLayoutMode;
  /** IANA zone (or "UTC") for Admin dates. Admin-only: it reveals the household's location. */
  readonly timeZone: string;
  readonly updatedAt: string;
}

export type UpdateDisplaySettingsInput = Omit<DisplaySettings, "revision" | "updatedAt"> & {
  readonly expectedRevision: number;
};

export interface TapCardDisplaySettings {
  readonly revision: number;
  readonly showAbv: boolean;
  readonly showIbu: boolean;
  readonly showOg: boolean;
  readonly showFg: boolean;
  readonly showSrm: boolean;
  readonly remainingMode: TapCardRemainingMode;
  readonly updatedAt: string;
}

export type UpdateTapCardDisplaySettingsInput = Omit<
  TapCardDisplaySettings,
  "revision" | "updatedAt"
> & {
  readonly expectedRevision: number;
};

/** Which groups the line at the bottom of the display shows. */
export interface BottomLineSettings {
  readonly revision: number;
  readonly showOnDeck: boolean;
  readonly showConditioning: boolean;
  readonly showColdCrashing: boolean;
  readonly showFermenting: boolean;
  readonly updatedAt: string;
}

export type UpdateBottomLineSettingsInput = Omit<BottomLineSettings, "revision" | "updatedAt"> & {
  readonly expectedRevision: number;
};

export interface TapCardDisplayOverride {
  readonly tapId: string;
  readonly showAbv: boolean | null;
  readonly showIbu: boolean | null;
  readonly showOg: boolean | null;
  readonly showFg: boolean | null;
  readonly showSrm: boolean | null;
  readonly updatedAt: string;
}

export interface TapCardDisplayOverridePatch {
  readonly showAbv?: boolean | null;
  readonly showIbu?: boolean | null;
  readonly showOg?: boolean | null;
  readonly showFg?: boolean | null;
  readonly showSrm?: boolean | null;
}

export interface EffectiveTapCardDisplaySettings {
  readonly tapId: string;
  readonly settings: Omit<TapCardDisplaySettings, "revision" | "updatedAt">;
  readonly override: TapCardDisplayOverride | null;
}

const CUSTOM_DISPLAY_ACCENT = /^#[0-9a-f]{6}$/;

export function isDisplayAccent(value: unknown): value is DisplayAccent {
  return (
    typeof value === "string" &&
    (DISPLAY_ACCENTS.includes(value as (typeof DISPLAY_ACCENTS)[number]) ||
      CUSTOM_DISPLAY_ACCENT.test(value))
  );
}
