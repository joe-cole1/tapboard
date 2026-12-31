import type {
  BottomLineSettings,
  DisplayFont,
  DisplayLayoutMode,
  DisplayTheme,
  TapCardDisplaySettings,
} from "../display/types.ts";
import type { PublicDashboardView, PublicDisplayDefaultsView } from "./dashboard.ts";

/** The colors one mini Tap card in a theme card is drawn with. */
export interface ThemeCardScene {
  readonly background: string;
  readonly surface: string;
  readonly border: string;
  readonly text: string;
  readonly muted: string;
  readonly accent: string;
  readonly secondary: string;
}

export interface DisplayChoice<Value extends string = string> {
  readonly value: Value;
  readonly label: string;
}

export interface ThemeCardOption extends DisplayChoice<DisplayTheme> {
  /** Font class for the theme name: the theme's heading font, or system. */
  readonly font: DisplayFont;
  /** One scene, or a dark and a light scene for Auto. */
  readonly scenes: readonly ThemeCardScene[];
}

/** The default theme in words. */
export interface DisplaySummaryView {
  readonly tapboardName: string;
  readonly theme: string;
  readonly accent: string;
  readonly font: string;
}

/** What This display and Default theme both show: the choices, and the dashboard as guests see it. */
export interface DisplayStudioView {
  /** Admin's own colors with this accent, and every font for the font cards. */
  readonly stylesheet: string;
  readonly themes: readonly ThemeCardOption[];
  readonly fonts: readonly DisplayChoice[];
  readonly accents: readonly DisplayChoice[];
  readonly dashboard: PublicDashboardView;
  /** No Tap is on display, so the dashboard holds a made-up card. */
  readonly isSample: boolean;
}

export interface DefaultThemeView extends DisplayStudioView {
  readonly look: {
    readonly revision: number;
    readonly tapboardName: string;
    readonly theme: DisplayTheme;
    readonly font: DisplayFont;
    /** A named accent, or `custom` with its color. */
    readonly accent: string;
    readonly accentCustom?: string;
    readonly layoutMode: DisplayLayoutMode;
  };
  readonly tapCards: Omit<TapCardDisplaySettings, "updatedAt">;
  readonly bottomLine: Omit<BottomLineSettings, "updatedAt">;
  readonly tapOrder: {
    /** The order itself, so a move made on an older one is refused. */
    readonly revision: string;
    /** The Taps have places of their own, instead of standing by number. */
    readonly isCustom: boolean;
    readonly taps: readonly {
      readonly id: string;
      readonly label: string;
      /** It is off the display, and has this place when it returns. */
      readonly isHidden: boolean;
    }[];
  };
}

/** The preview frame can draw now. */
export const PREVIEW_READY = "tapboard:preview-ready";
export const PREVIEW_DRAW = "tapboard:preview-draw";

/** What Display Studio sends to its preview frame. */
export interface PreviewMessage {
  readonly type: typeof PREVIEW_DRAW;
  readonly dashboard: PublicDashboardView;
  /** The dashboard's display settings with the choices that aren't saved, or are this browser's. */
  readonly display: PublicDisplayDefaultsView;
}
