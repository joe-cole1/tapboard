import type { DisplayUnitSystem } from "../display/types.ts";
import type {
  ActionLink,
  AdminBadge,
  Blocker,
  ListFilter,
  ListPagination,
  PageTabs,
} from "./admin.ts";
import type { KegDrawing } from "./admin-keg-room.ts";
import type { ScaleReadout } from "./admin-taps.ts";

export interface KegListView {
  readonly documentTitle: string;
  readonly tabs: PageTabs;
  readonly filter: ListFilter;
  readonly kegs: readonly {
    readonly id: string;
    readonly name: string;
    readonly vessel: KegDrawing;
    /** The Filled Keg it holds, or null while it is empty. */
    readonly holds: ActionLink | null;
    /** The beverage it held last, while it was not cleaned since. */
    readonly uncleaned: string | null;
    readonly capacity: string;
    readonly emptyWeight: string;
    readonly badge: AdminBadge;
    /** How often it was filled, with its latest Filled Keg; null when it never was. */
    readonly history: ActionLink | null;
  }[];
  readonly pagination: ListPagination;
}

/** The units a Keg form asks for: the system it posts back, and each field's unit. */
export interface KegFormUnits {
  readonly system: DisplayUnitSystem;
  readonly capacity: string;
  readonly weight: string;
}

export interface NewKegView {
  readonly units: KegFormUnits;
  /** From the tag of a keg that Tapboard doesn't know yet. */
  readonly kegNumber: string | null;
  readonly presets: readonly (ActionLink & { readonly current: boolean })[];
  readonly preset: {
    readonly label: string;
    readonly capacity: string;
    readonly emptyWeight: string;
  } | null;
}

export interface KegView {
  readonly documentTitle: string;
  readonly title: string;
  readonly badge: AdminBadge;
  readonly units: KegFormUnits;
  readonly keg: {
    readonly id: string;
    readonly updatedAt: string;
    readonly updatedAtLabel: string;
    readonly kegNumber: number;
    readonly label: string;
    readonly capacity: string;
    readonly isActive: boolean;
    readonly emptyWeight: string;
    readonly emptyWeightLabel: string;
    /** The empty weight is a typical one, not this keg's own. */
    readonly isEstimate: boolean;
  };
  readonly holds: (ActionLink & { readonly state: string }) | null;
  readonly uncleaned: string | null;
  readonly fills: readonly {
    readonly id: string;
    readonly beverageName: string;
    readonly fillDate: string;
    readonly badge: AdminBadge;
    readonly endedAt: string | null;
    readonly endedAtLabel: string | null;
  }[];
  readonly maintenance: readonly {
    readonly id: string;
    readonly type: string;
    readonly recordedAt: string;
    readonly recordedAtLabel: string;
  }[];
  readonly corrections: readonly {
    readonly id: string;
    readonly change: string;
    readonly reason: string | null;
    readonly recordedAt: string;
    readonly recordedAtLabel: string;
  }[];
  readonly today: string;
  readonly tagAddress: string;
  readonly deletion: {
    readonly blockers: readonly Blocker[];
    readonly impact: string;
    readonly confirmationLabel: string;
  };
}

export interface KegWeighView {
  readonly documentTitle: string;
  readonly keg: { readonly id: string; readonly number: number; readonly updatedAt: string };
  /** The beverage that Tapboard thinks is still in it. */
  readonly holds: string | null;
  readonly saved: { readonly grams: number; readonly label: string };
  readonly choices: readonly (ActionLink & { readonly detail: string })[];
  readonly scale: {
    readonly tapId: string;
    readonly name: string;
    readonly href: string;
    readonly checkHref: string;
  } | null;
  /** What the scale shows now, until a weight is read. */
  readonly reading: ScaleReadout | null;
  readonly found: {
    readonly grams: number;
    readonly label: string;
    readonly difference: string;
    /** It was read before the scale was steady. */
    readonly isRough: boolean;
    /** It is far enough from the saved weight to ask about. */
    readonly mustConfirm: boolean;
    /** Why it can't be an empty keg's weight. */
    readonly refusal: string | null;
  } | null;
}
