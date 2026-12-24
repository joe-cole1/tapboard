import type { ConnectionSummary } from "../../connectors/types.ts";
import type { ReadScope } from "../../read-api/service.ts";
import { STATE_PATH } from "../../read-api/routes.ts";
import type { ReadKeyDetailDependencies, TargetDependencies } from "../contracts.ts";
import { targetBoxes, targets, ticked, ticks } from "./connection-targets.ts";
import { invalidForm } from "./forms.ts";

type Form = Readonly<Record<string, string>>;

/** A new key reads what is on the Taps, and nothing the public pages don't show. */
export const newReadKeyFields = (dependencies: TargetDependencies) => ({
  form: { name: "", taps: "all" } satisfies Form,
  ...targetBoxes(dependencies),
});

export function scopeFromForm(dependencies: TargetDependencies, form: Form): ReadScope {
  const { taps, equipment } = targets(dependencies);
  if (form.taps !== "all" && form.taps !== "chosen")
    invalidForm("Choose which Taps it may read.", "taps");
  return {
    tapIds: form.taps === "chosen" ? ticked(form, "tap", taps) : null,
    equipmentIds: ticked(form, "equipment", equipment),
    showMysteryNames: form.showMysteryNames === "on",
  };
}

export function readKeyDetail(
  dependencies: ReadKeyDetailDependencies,
  connection: ConnectionSummary,
  origin: string,
  time: (value: string) => { readonly datetime: string; readonly label: string },
): Readonly<Record<string, unknown>> {
  const { name, scope, keyPublicId, keyCreatedAt, createdAt, updatedAt } =
    dependencies.readKeyService.get(connection.id);
  return {
    form: {
      name,
      taps: scope.tapIds === null ? "all" : "chosen",
      ...ticks("tap", scope.tapIds ?? []),
      ...ticks("equipment", scope.equipmentIds),
      ...(scope.showMysteryNames ? { showMysteryNames: "on" } : {}),
    },
    ...targetBoxes(dependencies),
    revision: updatedAt,
    endpointUrl: `${origin}${STATE_PATH}`,
    keyPublicId,
    keyIssued: time(keyCreatedAt),
    added: time(createdAt),
  };
}
