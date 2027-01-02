import type { TargetChoice } from "../../../shared/web/admin-connections.ts";
import type { TargetDependencies } from "../contracts.ts";
import { isOn } from "./forms.ts";

/** Taps and Equipment that can be chosen for a connection, in the order Admin shows them. */
export function targets({ tapService, equipmentService }: TargetDependencies) {
  return {
    taps: tapService
      .listTaps()
      .filter((tap) => !tap.isRetired)
      .sort((left, right) => left.tapNumber - right.tapNumber)
      .map(({ id, tapNumber, name, enabled }) => ({
        id,
        tapNumber,
        enabled,
        label: name === null || name === "" ? `Tap ${tapNumber}` : `Tap ${tapNumber}: ${name}`,
      })),
    equipment: equipmentService.list(),
  };
}

/** A box for each Tap or piece of Equipment, named after what it stands for. */
export function targetTicks(
  dependencies: TargetDependencies,
  tapIds: readonly string[] | null,
  equipmentIds: readonly string[] | null,
): {
  readonly taps: TargetChoice;
  readonly equipment: TargetChoice;
} {
  const { taps, equipment } = targets(dependencies);
  return {
    taps: {
      isChosen: tapIds !== null,
      boxes: taps.map(({ id, label }) => ({
        name: `tap_${id}`,
        label,
        checked: tapIds?.includes(id) === true,
      })),
    },
    equipment: {
      isChosen: equipmentIds !== null,
      boxes: equipment.map(({ id, name }) => ({
        name: `equipment_${id}`,
        label: name,
        checked: equipmentIds?.includes(id) === true,
      })),
    },
  };
}

export const ticked = (
  form: Readonly<Record<string, string>>,
  prefix: string,
  all: readonly { readonly id: string }[],
) => all.filter(({ id }) => isOn(form[`${prefix}_${id}`])).map(({ id }) => id);
