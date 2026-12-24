import { ApplicationError } from "../../../shared/errors.ts";
import {
  validateAssignAuthorityInput,
  validateTelemetrySourceId,
} from "../../telemetry/telemetry-validation.ts";
import {
  MAX_TAP_INPUTS,
  TELEMETRY_AUTHORITY_ROLES,
  type TapInput,
  type TapInputs,
  type TelemetryAuthorityRole,
} from "../../telemetry/types.ts";
import type { RenderTapDetailDependencies } from "../contracts.ts";
import { ORDINALS } from "./connection-presentation.ts";
import { sinceLabel } from "./connection-sentences.ts";

const JOB_LABELS: Readonly<Record<TelemetryAuthorityRole, string>> = {
  level: "Scale (keg level, and pours without a flow meter)",
  condition: "Temperature and pressure",
  flow: "Flow meter (pours)",
};

/** The form's fields for a job: `levelSourceId`, then `levelSourceId2` and `levelSourceId3`. */
const choiceFields = (role: TelemetryAuthorityRole): readonly string[] =>
  Array.from({ length: MAX_TAP_INPUTS }, (_, index) =>
    index === 0 ? `${role}SourceId` : `${role}SourceId${index + 1}`,
  );

export const SENSOR_FIELDS = TELEMETRY_AUTHORITY_ROLES.flatMap(choiceFields);

export function tapInputsFromForm(form: Readonly<Record<string, string | undefined>>): TapInputs {
  const { levelSourceId, conditionSourceId, flowSourceId } = form;
  // Every job's first choice must be there, so half a form never clears a sensor.
  const first = validateAssignAuthorityInput({ levelSourceId, conditionSourceId, flowSourceId });
  const choices = (role: TelemetryAuthorityRole) => {
    const chosen = [...first[role]];
    for (const field of choiceFields(role).slice(1)) {
      const sourceId = form[field] ?? "";
      if (sourceId === "") continue;
      if (chosen.includes(sourceId))
        throw new ApplicationError({
          category: "validation",
          code: "taps.sensor_chosen_twice",
          clientMessage: "Choose a sensor only once for each job.",
          details: { field },
        });
      chosen.push(validateTelemetrySourceId(sourceId, field));
    }
    return chosen;
  };
  return { level: choices("level"), condition: choices("condition"), flow: choices("flow") };
}

type SensorDependencies = Pick<
  RenderTapDetailDependencies,
  "displayService" | "signalService" | "telemetryService"
>;

/** Which of a job's choices is used now and why; empty for a job with one choice or none. */
function inputNote(
  choices: readonly TapInput[],
  name: (sourceId: string) => string,
  since: string,
  pouring: boolean,
): string {
  const position = choices.findIndex((choice) => choice.inUse);
  if (choices.length < 2 || position < 0) return "";
  const used = choices[position]!;
  if (used.silent && choices.some((choice) => choice.heardAt !== null && !choice.silent))
    return pouring
      ? `${name(used.sourceId)} went quiet. Waiting for the pour to finish before switching.`
      : `${name(used.sourceId)} went quiet. The next reading of another choice takes over.`;
  if (used.silent) return `Using ${name(used.sourceId)}, but none of these is reporting now.`;
  if (position === 0) return `Using ${name(used.sourceId)}, the first choice.`;
  const first = name(choices[0]!.sourceId);
  return `Using ${name(used.sourceId)} since ${since}, because ${first} went quiet. ${first} returns after five steady minutes, once no beer is pouring.`;
}

/** The notes under each job, by the name a live save updates them with. */
export function inputNotes(
  { displayService, telemetryService }: Omit<SensorDependencies, "signalService">,
  tapId: string,
): Readonly<Record<string, string>> {
  const inputs = telemetryService.getTapInputs(tapId);
  const authority = telemetryService.getTapAuthority(tapId);
  const names = new Map(telemetryService.listSources().map((source) => [source.id, source.name]));
  const { timeZone } = displayService.getSettings();
  const pouring = telemetryService.isPourInProgress(tapId);
  return Object.fromEntries(
    TELEMETRY_AUTHORITY_ROLES.map((role) => {
      const changedAt = authority[role]?.changedAt;
      return [
        `${role}Note`,
        inputNote(
          inputs[role],
          (sourceId) => names.get(sourceId) ?? "a deleted sensor",
          changedAt === undefined ? "" : sinceLabel(changedAt, new Date(), timeZone),
          pouring,
        ),
      ];
    }),
  );
}

/** The Sensors form: every job's choices, and what each can be. */
export function sensorJobs(dependencies: SensorDependencies, tapId: string) {
  const { signalService, telemetryService } = dependencies;
  const inputs = telemetryService.getTapInputs(tapId);
  const notes = inputNotes(dependencies, tapId);
  // A disabled source can't be chosen, and a mapped one only for the jobs its mapping gives this
  // Tap, or that it already has.
  const sources = telemetryService.listSources().filter((source) => source.disabledAt === null);
  const mappedRoles = signalService.mappedRoles(tapId);
  return TELEMETRY_AUTHORITY_ROLES.map((role) => {
    const chosen = inputs[role].map(({ sourceId }) => sourceId);
    const options = sources
      .filter(({ id }) => chosen.includes(id) || (mappedRoles.get(id)?.has(role) ?? true))
      .slice(0, 200)
      .map(({ id, name }) => ({ id, name }));
    return {
      label: JOB_LABELS[role],
      note: { name: `${role}Note`, text: notes[`${role}Note`]! },
      options,
      choices: choiceFields(role).map((name, index) => ({
        name,
        label: `${ORDINALS[index]![0]!.toUpperCase()}${ORDINALS[index]!.slice(1)} choice`,
        value: chosen[index] ?? "",
      })),
    };
  });
}
