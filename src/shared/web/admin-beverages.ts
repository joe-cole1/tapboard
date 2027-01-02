import type { VesselGeometryDescriptor } from "../story/types.ts";
import type { PublicFlavorProfile } from "../story/profile.ts";
import type { CasualForm, Glass, StyleCredit } from "./party.ts";
import type {
  AdminBadge,
  ActionLink,
  ListFilter,
  ListPagination,
  PageTabs,
  RatingsTable,
} from "./admin.ts";

/** An address this one leads to instead, with what to say there already in it. */
export interface MovedView {
  moved: string;
}

export interface Drawing {
  graphic: VesselGeometryDescriptor;
  accessibleLabel: string;
  displayColor: string;
}

export interface BeverageListView {
  beverages: readonly {
    id: string;
    name: string;
    vessel: Drawing;
    source: string;
    beverageTypeLabel: string;
    style: string | null;
    abv: number | null;
    fillGlass: string | null;
    currentUsage: number;
  }[];
  /** What is on its way, on the first page of the whole list only. */
  coming?: {
    brewing: readonly {
      id: string;
      name: string;
      style: string | null;
      stage: string;
      days: string;
      display: string;
    }[];
    readyToKeg: readonly { beverageId: string; name: string }[];
    readyToKegMore: number;
    candidates: readonly {
      sourceBatchId: string;
      name: string;
      number: string | null;
      status: string;
      style: string | null;
    }[];
    notOffered: readonly string[];
  };
  filter: ListFilter;
  empty: { title: string; text: string };
  pagination: ListPagination;
}

interface ComparisonCounts {
  n: number;
  exact: number;
  oneOff: number;
  twoPlus: number;
  tooLow: number;
  tooHigh: number;
  missingEstimate: number;
}

export interface CalibrationView {
  bars: readonly {
    axis: string;
    label: string;
    allToday: ComparisonCounts;
    allWhenTasted: ComparisonCounts;
    today: ComparisonCounts;
    whenTasted: ComparisonCounts;
    styleOnly: number;
    visible: {
      left: number;
      tappedSame: number;
      tappedHigher: number;
      tappedLower: number;
      missingStored: number;
    };
  }[];
  evidence: readonly {
    id: string;
    name: string;
    bars: readonly { axis: string; estimateDiffers: boolean; recipeSavedSinceTasting: boolean }[];
  }[];
  hasEligibleAnswers: boolean;
  hasTastings: boolean;
}

export interface RecipeFileView {
  maxFileBytes: number;
  /** The address names a file that is no longer waiting. */
  gone: boolean;
  file: {
    id: string;
    format: string;
    rows: readonly (
      | { row: number; name: string; problem: string }
      | {
          row: number;
          name: string;
          problem: null;
          style: string | null;
          abv: number | null;
          chosen: boolean;
          addedAs: { id: string; name: string } | null;
          repeated: boolean;
        }
    )[];
  } | null;
}

interface Option {
  value: string;
  label: string;
}

export interface GlassOption {
  id: string;
  label: string;
  graphic: VesselGeometryDescriptor;
}

export interface ColourPicker {
  showSrm: boolean;
  linked: boolean;
  swatches: readonly { value: string; color: string; selected: boolean }[];
  exactSelected: boolean;
  srmExact: number | "";
  srmOverridden: boolean;
  srmLabels: { inherited: string; overridden: string };
  colour: string;
  colourOverridden: boolean;
  colourLabels: { inherited: string; overridden: string };
  colourResetLabel: string;
}

export interface NewBeverageView {
  beverageTypes: readonly Option[];
  glasses: readonly GlassOption[];
  colourPicker: ColourPicker;
}

/** A BJCP style, as Admin names it. */
export interface StyleName {
  code: string;
  name: string;
}

export interface StyleChoice {
  selected: string | null;
  automatic: StyleName | null;
  options: readonly StyleName[];
}

export interface BeverageDetailCommon {
  documentTitle: string;
  header: { title: string; colourCue: string; badge: AdminBadge };
  tabs: PageTabs;
  beverage: {
    id: string;
    linked: boolean;
    updatedAt: string;
    updatedAtLabel: string;
  };
}

/** What a beverage pours as. Brewfather supplies it, or the operator does. */
export interface BeverageValues {
  name: string;
  beverageType: string;
  style: string | null;
  abv: number | null;
  ibu: number | null;
  og: number | null;
  fg: number | null;
  manualDensityOverride: number | null;
  description: string | null;
  fillGlass: string | null;
}

export interface BeverageInfoTab {
  lastSyncedAtLabel: string | null;
  usage: { current: number; total: number };
  values: BeverageValues & { srm: number | null; beverageTypeLabel: string };
  beverageTypes: readonly Option[];
  brewing: {
    revision: string;
    status: string;
    stage: string | null;
    since: string | null;
    hidden: boolean;
    mystery: boolean;
    stages: readonly Option[];
  };
  styleChoice: StyleChoice | null;
}

export interface BeveragePresentationTab {
  values: BeverageValues;
  /** A linked beverage's values, each with where it comes from. */
  overrides:
    | readonly {
        field: keyof BeverageValues;
        mode: "inherit" | "clear" | "value";
        canClear: boolean;
        source: string;
        used: string;
        value: string;
      }[]
    | null;
  beverageTypes: readonly Option[];
  glasses: readonly GlassOption[];
  colourPicker: ColourPicker;
  colourIntro: string;
  styleChoice: StyleChoice | null;
}

export interface BeverageUsageTab {
  usage: { current: number; total: number };
  currentFills: readonly {
    id: string;
    kegNumber: number;
    kegLabel: string | null;
    badge: AdminBadge;
    tapId: string | null;
    tapNumber: number | null;
    fillDate: string;
  }[];
  ratings: RatingsTable | null;
  availableKegs: readonly { id: string; kegNumber: number; label: string | null }[];
}

export interface BeverageRecipeTab {
  /** Whether a recipe file can be imported, or what one import or an earlier link left. */
  recipeImport: "imported" | "source" | "unavailable" | "available" | null;
  maxFileBytes: number;
  sourceRecipes: readonly {
    title: string | null;
    isPartial: boolean;
    notes: string | null;
    ingredients: readonly { name: string; amount: string | null }[];
  }[];
  /** The operator's own recipe as JSON, or null on a linked beverage. */
  customRecipeJson: string | null;
}

export interface BeverageFlavorTab {
  beer: boolean;
  profile: PublicFlavorProfile | null;
  history: readonly {
    id: string;
    updatedAt: string;
    date: string;
    kegNumber: number | null;
    isPublic: boolean;
  }[];
  details: {
    scalars: readonly {
      label: string;
      valueLabel: string;
      provenanceLabel: string;
      limitations: readonly string[];
    }[];
    coverage: readonly {
      label: string;
      present: boolean;
      acceptedCount: number | null;
      resolvedCount: number | null;
      classifiedFraction: number | null;
    }[];
    reasons: readonly { label: string; text: string }[];
    catalogGaps: readonly string[];
    modelVersion: string | null;
    catalogVersion: string | null;
    diagnostics: readonly string[];
  } | null;
}

export interface BeverageDeleteTab {
  name: string;
  impact: string;
}

export type BeverageDetailView = BeverageDetailCommon &
  (
    | ({ tab: "info" } & BeverageInfoTab)
    | ({ tab: "presentation" } & BeveragePresentationTab)
    | ({ tab: "usage" } & BeverageUsageTab)
    | ({ tab: "recipe" } & BeverageRecipeTab)
    | ({ tab: "flavor" } & BeverageFlavorTab)
    | ({ tab: "delete" } & BeverageDeleteTab)
  );

/** `/admin/beverages/:id/taste`: tasting alone, or changing the last tasting. */
export interface TasteView {
  path: string;
  name: string;
  glass: Glass;
  /** Where this was opened from, for the way back. */
  parent: ActionLink;
  tap: number;
  /** The tasting this form changes, or null for a new one. */
  editing: string | null;
  /** Style and strength, where they don't give away what the host wants to find out. */
  facts: string;
  /** Null for a drink without styles and recipe hints. */
  guidance: {
    readonly hasStyle: boolean;
    /** Where the style is set. */
    readonly styleHref: string;
  } | null;
  /** The switches, as they were left. */
  settings: { readonly bjcp: boolean; readonly predictions: boolean; readonly public: boolean };
  style:
    | (StyleCredit & {
        readonly code: string;
        /** The beer's numbers beside the style's. */
        readonly summary: string | null;
      })
    | null;
  previous: string | null;
  /** The form's record, as `parseForm` reads it. */
  fields: Readonly<Record<string, string>>;
  form: Omit<CasualForm, "path" | "answerId" | "answered">;
  /** What a bar without an answer says, by its key. */
  unanswered: Readonly<Record<string, string>>;
  /** Why the recipe says what it does, while hints are on. */
  reasons: readonly string[];
  hasGreen: boolean;
  green: boolean;
  note: string | null;
}

export interface SavedTastingView {
  name: string;
  parent: ActionLink;
  /** Whether guests see it, in words. */
  notice: string | null;
  previewTitle: string;
  profile: PublicFlavorProfile | null;
  summary: string | null;
  editHref: string;
}
