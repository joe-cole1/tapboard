import type { ReadKeyFields } from "../../../shared/web/admin-connections.ts";
import type { ReadScope } from "../../read-api/service.ts";
import type { ReadKeyDependencies, TargetDependencies } from "../contracts.ts";
import { targets, targetTicks, ticked } from "./connection-targets.ts";
import { invalidForm, isOn } from "./forms.ts";

/** A new key reads what is on the Taps, and nothing the public pages don't show. */
export const newReadKeyFields = (dependencies: TargetDependencies): ReadKeyFields =>
  fields(dependencies, "", { tapIds: null, equipmentIds: [], showMysteryNames: false });

export function readKeyFields(
  dependencies: ReadKeyDependencies,
  id: string,
): ReadKeyFields & { readonly revision: string } {
  const { name, scope, updatedAt } = dependencies.readKeyService.get(id);
  return { ...fields(dependencies, name, scope), revision: updatedAt };
}

function fields(
  dependencies: TargetDependencies,
  name: string,
  { tapIds, equipmentIds, showMysteryNames }: ReadScope,
): ReadKeyFields {
  const { taps, equipment } = targetTicks(dependencies, tapIds, equipmentIds);
  return { name, taps, equipment: equipment.boxes, showMysteryNames };
}

export function scopeFromForm(
  dependencies: TargetDependencies,
  form: Readonly<Record<string, string>>,
): ReadScope {
  const { taps, equipment } = targets(dependencies);
  if (form.taps !== "all" && form.taps !== "chosen")
    invalidForm("Choose which Taps it may read.", "taps");
  return {
    tapIds: form.taps === "chosen" ? ticked(form, "tap", taps) : null,
    equipmentIds: ticked(form, "equipment", equipment),
    showMysteryNames: isOn(form.showMysteryNames),
  };
}
