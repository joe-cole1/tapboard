import type { EquipmentMetric } from "../equipment/types.ts";
import type { LiveStateTarget } from "./live-state.ts";
import type { StateMessage } from "./messages.ts";
import type { SendingSettings } from "./types.ts";
import {
  EQUIPMENT_SENSORS,
  LIVE_STATE_MARKER,
  sensorTemplate,
  TAP_SENSORS,
  type StateSensor,
} from "./state-sensors.ts";

/** Where Home Assistant looks for devices, unless someone changed it there. */
const DISCOVERY = "homeassistant/device";

/** `word` starts every topic of one connection, so two Tapboards can share a broker. */
export const statusTopic = (word: string): string => `${word}/status`;

/** By ID, because a Tap's number and Equipment's name can change. */
export const stateTopic = (word: string, { kind, id }: LiveStateTarget): string =>
  `${word}/${kind}/${id}/state`;

export const discoveryTopic = (word: string, { id }: LiveStateTarget): string =>
  `${DISCOVERY}/${word}_${id}/config`;

/** Whether only Tapboard itself sends to a topic, so it must never be read as a sensor. */
export const isOwnTopic = (word: string, topic: string): boolean =>
  topic === word || topic.startsWith(`${word}/`) || topic.startsWith(`${DISCOVERY}/${word}_`);

/** Everything a broker may hold a state of, and what it is sent now. */
export function liveStateTargets(
  settings: SendingSettings | undefined,
  taps: readonly { readonly id: string; readonly enabled: boolean; readonly isRetired: boolean }[],
  equipment: readonly { readonly id: string }[],
): { readonly known: readonly LiveStateTarget[]; readonly sent: readonly LiveStateTarget[] } {
  const chosen = settings?.liveState?.equipmentIds ?? [];
  const tap = ({ id }: { readonly id: string }) => ({ kind: "tap" as const, id });
  const item = (id: string) => ({ kind: "equipment" as const, id });
  const existing = equipment.map(({ id }) => id);
  return {
    // Chosen Equipment stays in the settings after it was removed.
    known: [...taps.map(tap), ...[...new Set([...existing, ...chosen])].map(item)],
    sent: [
      ...taps
        .filter(
          ({ id, enabled, isRetired }) =>
            enabled && !isRetired && settings?.filter.tapIds?.includes(id) !== false,
        )
        .map(tap),
      ...existing.filter((id) => chosen.includes(id)).map(item),
    ],
  };
}

/**
 * Describes one Tap or piece of Equipment to Home Assistant, as a device with its sensors. A sensor
 * with nothing but its platform is one Home Assistant removes, if it had it.
 */
export function discoveryMessage(
  word: string,
  message: StateMessage,
  metrics: readonly EquipmentMetric[],
): string {
  const target: LiveStateTarget = { kind: message.target, id: message.id };
  const topic = stateTopic(word, target);
  const device = `${word}_${message.id}`;
  const component = (sensor: StateSensor) => {
    const { key, label, number } = sensor;
    const { state, available } = sensorTemplate(sensor, "value_json");
    return {
      platform: "sensor",
      name: label,
      unique_id: `${device}_${key}`,
      state_topic: topic,
      // Rendered as "None", which shows as unknown. Nothing at all would leave the last value there.
      value_template:
        number === undefined ? `{{ ${state} }}` : `{{ ${state} if ${available} else none }}`,
      json_attributes_topic: topic,
      json_attributes_template: `{{ {'${LIVE_STATE_MARKER}': true, 'status': value_json.status} | tojson }}`,
      availability_topic: statusTopic(word),
      ...(number === undefined
        ? {}
        : {
            unit_of_measurement: number.unit,
            state_class: "measurement",
            ...(number.deviceClass === undefined ? {} : { device_class: number.deviceClass }),
          }),
    };
  };
  const components =
    message.target === "tap"
      ? TAP_SENSORS.map((sensor) => [sensor.key, component(sensor)])
      : Object.entries(EQUIPMENT_SENSORS).map(([metric, sensor]) => [
          sensor.key,
          metrics.includes(metric as EquipmentMetric) ? component(sensor) : { platform: "sensor" },
        ]);
  return JSON.stringify({
    device: {
      identifiers: [device],
      // Never the beer: a Mystery's name stays out, and the device keeps its name.
      name: message.target === "tap" ? `Tap ${message.tap.number}` : message.equipment.name,
    },
    origin: { name: "Tapboard" },
    components: Object.fromEntries(components) as Record<string, unknown>,
  });
}
