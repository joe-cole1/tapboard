import type {
  DisplayAccent,
  DisplayFont,
  DisplayLayoutMode,
  TapCardRemainingMode,
  DisplayTheme,
  DisplayUnitSystem,
} from "../display/types.ts";
import type { VesselGeometryDescriptor } from "../story/types.ts";
import type { PublicTapWarView } from "./tap-wars.ts";

export interface PublicDisplayDefaultsView {
  readonly revision: number;
  readonly tapboardName: string;
  readonly theme: DisplayTheme;
  readonly font: DisplayFont;
  readonly accent: DisplayAccent;
  readonly unitSystem: DisplayUnitSystem;
  readonly showServingTemperature: boolean;
  readonly layoutMode: DisplayLayoutMode;
  readonly remainingMode: TapCardRemainingMode;
}

export interface PublicHeaderView {
  readonly tapboardName: string;
  readonly connectivity: "healthy" | "degraded" | "disconnected";
  readonly connectivityLabel: string;
}

export type PublicTapBadge = "low" | "new" | "featured";

export interface PublicTapCardView {
  readonly id: string;
  readonly tapNumber: number;
  /** Legacy tap identity retained for public API consumers. */
  readonly tapName: string | null;
  readonly graphicId: string;
  /** Present on projections produced by PublicStoryService. */
  readonly graphic?: VesselGeometryDescriptor;
  readonly displayColor: string;
  readonly beverageName: string | null;
  readonly style: string | null;
  /** Legacy ABV value retained alongside the display-ready metric rail. */
  readonly abv: number | null;
  readonly metrics: readonly PublicTapMetricView[];
  readonly description: string | null;
  /** Present on projections produced by PublicStoryService. */
  readonly title?: string;
  readonly accessibleLabel?: string;
  readonly storyPath?: string | null;
  readonly fillId: string | null;
  readonly fillPercent: number | null;
  readonly remainingVolumeMl: number | null;
  readonly capacityMl: number | null;
  readonly servingsRemaining: number | null;
  readonly daysRemaining: number | null;
  /** The words for `daysRemaining`, "New!" while it is too early to tell, or nothing. */
  readonly estimate: string | null;
  readonly temperatureC: number | null;
  readonly waitingForMeasurement: boolean;
  /** Beer is flowing right now. */
  readonly pouring: boolean;
  /** The one thing a guest should know instead of a current reading, or null. */
  readonly statusMessage: string | null;
  readonly health: "healthy" | "degraded" | "unknown";
  readonly badges: readonly PublicTapBadge[];
}

export type PublicTapMetricKey = "abv" | "ibu" | "og" | "fg" | "srm";

export interface PublicTapMetricView {
  readonly key: PublicTapMetricKey;
  readonly label: "ABV" | "IBU" | "OG" | "FG" | "SRM";
  /** A display-ready value. Hidden or unavailable values are not serialized. */
  readonly value: string;
}

export interface PublicBrewingGroup {
  readonly label: string;
  readonly items: readonly {
    readonly name: string;
    readonly style: string | null;
    readonly days: string | null;
  }[];
}

export interface PublicOnDeckItemView {
  readonly fillId: string;
  readonly name: string;
  readonly style: string | null;
}

export interface PublicOnDeckView {
  readonly items: readonly PublicOnDeckItemView[];
  /** Batches that aren't in a keg yet, by stage; only what is switched on and not empty. */
  readonly brewing: readonly PublicBrewingGroup[];
}

export interface PublicDashboardView {
  readonly sharedDisplay: PublicDisplayDefaultsView;
  readonly header: PublicHeaderView;
  readonly taps: readonly PublicTapCardView[];
  readonly onDeck: PublicOnDeckView;
  /** Present on application-produced dashboards; optional for legacy render fixtures. */
  readonly tapWars?: PublicTapWarView | null;
  readonly ssePath: "/api/public/events";
}
