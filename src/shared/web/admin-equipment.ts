import type { DisplayUnitSystem } from "../display/types.ts";
import type { ActionLink, AdminBadge, Blocker, PageTabs, TimeLabel } from "./admin.ts";

export interface EquipmentListView {
  readonly documentTitle: string;
  readonly tabs: PageTabs;
  readonly equipment: readonly {
    readonly name: string;
    readonly href: string;
    /** Empty when the name says it already. */
    readonly kind: string;
    /** Its latest readings in one line, or empty. */
    readonly values: string;
    readonly badge: AdminBadge;
    /** What is wrong with it, or empty. */
    readonly detail: string;
  }[];
}

export interface EquipmentKindOption {
  readonly value: string;
  readonly label: string;
}

export interface NewEquipmentView {
  readonly kinds: readonly EquipmentKindOption[];
}

export interface EquipmentView {
  readonly documentTitle: string;
  readonly id: string;
  readonly name: string;
  readonly kind: string;
  readonly kindLabel: string;
  readonly kinds: readonly EquipmentKindOption[];
  readonly badge: AdminBadge;
  readonly updatedAt: string;
  readonly units: DisplayUnitSystem;
  readonly problems: readonly string[];
  readonly readings: readonly {
    readonly label: string;
    readonly value: string | null;
    readonly measured: TimeLabel | null;
    readonly isOld: boolean;
    readonly connection: ActionLink;
  }[];
  readonly limits: readonly {
    readonly metric: string;
    readonly title: string;
    readonly unit: string;
    readonly low: string;
    readonly high: string;
    /** In minutes. */
    readonly wait: string;
  }[];
  readonly warnings: readonly {
    readonly id: string;
    readonly label: string;
    /** The value that started it. */
    readonly value: string | null;
    readonly started: TimeLabel;
    readonly ended: TimeLabel | null;
    readonly isSeen: boolean;
  }[];
  readonly removeBlockers: readonly Blocker[];
}
