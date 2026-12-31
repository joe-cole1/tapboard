import type { SCORESHEETS } from "../judging/scoring.ts";
import type { JudgeEditor } from "./party.ts";

/** The choices that set up one entry for judging, before its scoresheet. */
export interface JudgingSetup {
  readonly formats: readonly { readonly value: string; readonly label: string }[];
  readonly format: string;
  readonly styles: readonly { readonly id: string; readonly label: string }[];
  readonly style: {
    readonly id: string;
    readonly label: string;
    readonly declarations: readonly {
      readonly key: string;
      readonly label: string;
      readonly required: boolean;
      readonly options: readonly string[] | null;
    }[];
  } | null;
  readonly servings: readonly string[];
}

/** `/admin/tastings/solo/start`: what to judge, and an empty scoresheet for it. */
export interface SoloStartView {
  readonly documentTitle: string;
  readonly beverage: { readonly id: string; readonly name: string };
  readonly fillId: string;
  readonly setup: JudgingSetup;
  /** Once a style is chosen. Its entry has no details yet. */
  readonly editor: JudgeEditor | null;
}

export type SheetReadout = Pick<JudgeEditor, "sheet" | "total" | "rank"> & {
  readonly scoring: (typeof SCORESHEETS)[keyof typeof SCORESHEETS];
};

/** `/admin/tastings/solo/:id`: a saved scoresheet, to read or to change. */
export interface SoloSheetView {
  readonly documentTitle: string;
  readonly beverage: { readonly id: string; readonly name: string };
  readonly editor: JudgeEditor;
  /** The revision in the address, when that is not the latest one. */
  readonly older: (SheetReadout & { readonly revision: number }) | null;
  readonly history: readonly { readonly revision: number; readonly total: number }[];
  readonly context: readonly (readonly [string, string])[];
}
