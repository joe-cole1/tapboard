import type { VesselGeometryDescriptor } from "../story/types.ts";
import type { ActionLink, AdminBadge } from "./admin.ts";
import type { DisplayUnitSystem } from "../display/types.ts";
import type { PublicDisplayDefaultsView, PublicTapCardView } from "./dashboard.ts";

interface KegReference {
  kegId: string | null;
  kegNumber: number | null;
  kegLabel: string | null;
}

interface Assignment extends KegReference {
  fillId: string;
  beverageName: string | null;
}

export interface TapListView {
  taps: readonly {
    id: string;
    tapNumber: number;
    name: string | null;
    assignment: Assignment | null;
    assignmentLabel: string;
    kegLabel: string | null;
    tastingReminder: string | null;
    remaining: string;
    healthBadge: AdminBadge;
    statusBadge: AdminBadge;
    vessel: {
      graphic: VesselGeometryDescriptor;
      accessibleLabel: string;
      fillPercent: number | null;
      displayColor: string;
    } | null;
  }[];
  filter: {
    search: { value: string; placeholder: string } | null;
    clearHref: string | null;
    selects: readonly {
      name: string;
      label: string;
      options: readonly { value: string; label: string; selected: boolean }[];
    }[];
  };
  empty: { title: string; text: string };
  pagination: {
    total: number;
    page: number;
    pageCount: number;
    previousHref: string | null;
    nextHref: string | null;
  };
}

export interface TapFormUnits {
  system: DisplayUnitSystem;
  pressure: string;
  lineLength: string;
  lineDiameter: string;
}

export interface NewTapView {
  units: TapFormUnits;
  suggestedNumber: number;
}

export interface TapDetailCommon {
  documentTitle: string;
  header: { title: string; badge: AdminBadge };
  taste: ActionLink | null;
  tabs: { label: string; items: readonly (ActionLink & { current: boolean })[] };
  breadcrumbParents?: readonly ActionLink[];
  tap: {
    identity: {
      id: string;
      tapNumber: number;
      name: string | null;
      levelPaused: boolean;
      tagAddress: string;
      updatedAt: string;
      updatedAtLabel: string;
      confirmationLabel: string;
    };
    lifecycle: { enabled: boolean; isRetired: boolean; firstUsedAtLabel: string };
  };
}

export interface TapCardTab {
  assignment: {
    active: Assignment | null;
    mystery: { enabled: boolean } | null;
    revealSwitches: readonly { name: string; label: string; checked: boolean }[];
  };
  publicPreview: PublicTapCardView | null;
  displayDefaults: PublicDisplayDefaultsView | null;
  cardMetrics: readonly {
    field: string;
    label: string;
    shown: boolean;
    overridden: boolean;
    displayDefault: boolean;
  }[];
}

export interface TapConfiguration {
  gasType: string | null;
  servingPressure: string;
  lineLength: string;
  lineDiameter: string;
  notes: string | null;
  units: TapFormUnits;
}

interface Blocker {
  text: string;
  href: string;
  linkLabel: string;
}

export interface TapIdentityTab {
  configuration: TapConfiguration;
  assignment: {
    active: (Assignment & { assignedAtLabel: string }) | null;
    actions: readonly ActionLink[];
  };
  assignableFills: readonly { id: string; label: string }[];
  moveTargets: readonly { id: string; tapNumber: number; name: string | null }[];
  deletionImpact: object | null;
  blockers: { retire: readonly Blocker[]; delete: readonly Blocker[] };
}

interface ConfigField {
  name: string;
  label: string;
  help: string;
  override: string | number | boolean | null;
}

interface ConfigGroup<Field extends ConfigField> {
  title: string;
  description: string;
  fields: readonly Field[];
}

export interface TapSensorsTab {
  unitSystem: DisplayUnitSystem;
  telemetry: {
    authoritySummary: string;
    pressureLabel: string;
    jobs: readonly {
      label: string;
      note: { text: string };
      options: readonly { id: string; name: string }[];
      choices: readonly { name: string; label: string; value: string }[];
    }[];
  };
  detector: {
    scale: { summary: string; warnings: readonly string[] } | null;
    groups: readonly ConfigGroup<ConfigField & { placeholder: string }>[];
  };
  health: {
    overview: {
      badge: AdminBadge;
      checks: readonly { label: string; stateLabel: string; reasonLabel: string | null }[];
    };
    warnings: readonly { id: string; label: string; reason: string }[];
    sections: readonly (ConfigGroup<
      ConfigField & { effective: unknown; effectiveLabel: string }
    > & { id: string })[];
  };
}

export interface TapMaintenanceTab {
  maintenance: {
    today: string;
    records: readonly { performedAt: string; performedAtLabel: string; typeLabel: string }[];
  };
}

export interface TapHistoryTab {
  history: {
    fills: readonly (Assignment & {
      assignedAt: string;
      assignedAtLabel: string;
      endedAt: string | null;
      endedAtLabel: string | null;
      endLabel: string;
    })[];
    activity: {
      items: readonly {
        occurredAt: string;
        occurredAtLabel: string;
        sentence: string;
        actorLabel: string;
      }[];
      hasCursor: boolean;
      nextHref: string | null;
    } | null;
  };
}

type Detail<Tab extends string, Data> = TapDetailCommon & { tab: Tab; tap: Data };
export type TapDetailView =
  | Detail<"card", TapCardTab>
  | Detail<"identity", TapIdentityTab>
  | Detail<"sensors", TapSensorsTab>
  | Detail<"maintenance", TapMaintenanceTab>
  | Detail<"history", TapHistoryTab>;

export interface TapSwapView {
  documentTitle: string;
  breadcrumbParents: readonly ActionLink[];
  tap: { label: string; retired: boolean; back: string };
  current: {
    id: string;
    label: string;
    left: string | null;
    takeOffHref: string;
    weighHref: string;
  } | null;
  waiting: readonly { id: string; label: string; onDeck: boolean; chosen: boolean }[];
}

export interface ScaleReadout {
  weight: string;
  state: string;
  tone: string;
  detail: string | null;
  /** Heavy enough for a keg to be standing on it. */
  couldBeKeg?: boolean;
}

export interface TapScaleView {
  documentTitle: string;
  breadcrumbParents: readonly ActionLink[];
  tap: {
    id: string;
    number: number;
    href: string;
    paused: boolean;
    pausedAt: string | null;
    beverageName: string | null;
  };
  scale: { name: string; key: string; sourceId: string } | null;
  choices: readonly (ActionLink & { id: string })[];
  step: "none" | "start" | "empty" | "known" | "result" | "verify";
  interrupted: boolean;
  startOverHref: string;
  units: { system: DisplayUnitSystem; weight: string };
  empty: number | null;
  loaded: number | null;
  knownG: number | null;
  reading: ScaleReadout | null;
  result: {
    isRight: boolean;
    emptyLabel: string;
    knownLabel: string;
    shownLabel: string;
    isLight: boolean;
    scale: number;
    offset: number;
    before: { scale: number; offset: number } | null;
    zeroIsOff: boolean;
    factor: number;
  } | null;
}
