import type {
  DisplaySettings,
  TapCardDisplaySettings,
  BottomLineSettings,
} from "../../../shared/display/types.ts";

/**
 * The Default theme form's fields: a custom accent is the Custom choice plus its colour.
 * Units and serving temperature are System's form, so they stay out.
 */
export function safeDisplayResource(settings: DisplaySettings): {
  readonly tapboardName: string;
  readonly theme: DisplaySettings["theme"];
  readonly font: DisplaySettings["font"];
  readonly accent: string;
  readonly accentCustom?: string;
  readonly layoutMode: DisplaySettings["layoutMode"];
} {
  const custom = settings.accent.startsWith("#");
  return {
    tapboardName: settings.tapboardName,
    theme: settings.theme,
    font: settings.font,
    ...(custom ? { accent: "custom", accentCustom: settings.accent } : { accent: settings.accent }),
    layoutMode: settings.layoutMode,
  };
}

export function safeTapCardResource(
  settings: TapCardDisplaySettings,
): Omit<TapCardDisplaySettings, "revision" | "updatedAt"> {
  return {
    showAbv: settings.showAbv,
    showIbu: settings.showIbu,
    showOg: settings.showOg,
    showFg: settings.showFg,
    showSrm: settings.showSrm,
    remainingMode: settings.remainingMode,
  };
}

export function safeBottomLineResource(
  settings: BottomLineSettings,
): Omit<BottomLineSettings, "revision" | "updatedAt"> {
  return {
    showOnDeck: settings.showOnDeck,
    showConditioning: settings.showConditioning,
    showColdCrashing: settings.showColdCrashing,
    showFermenting: settings.showFermenting,
  };
}
