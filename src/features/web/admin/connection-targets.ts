import type { TargetDependencies } from "../contracts.ts";

type Form = Readonly<Record<string, string>>;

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

export function targetBoxes(dependencies: TargetDependencies) {
  const { taps, equipment } = targets(dependencies);
  return {
    taps: taps.map(({ id, label }) => ({ name: `tap_${id}`, label })),
    equipment: equipment.map(({ id, name }) => ({ name: `equipment_${id}`, label: name })),
  };
}

/** The ticked boxes of a list: their fields are named after what they stand for. */
export const ticked = (form: Form, prefix: string, all: readonly { readonly id: string }[]) =>
  all.filter(({ id }) => form[`${prefix}_${id}`] === "on").map(({ id }) => id);

export const ticks = (prefix: string, ids: readonly string[]): Form =>
  Object.fromEntries(ids.map((id) => [`${prefix}_${id}`, "on"]));
