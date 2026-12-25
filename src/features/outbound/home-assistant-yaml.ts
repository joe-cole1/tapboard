import type { EquipmentMetric } from "../equipment/types.ts";
import {
  EQUIPMENT_SENSORS,
  LIVE_STATE_MARKER,
  sensorTemplate,
  TAP_SENSORS,
  type StateSensor,
} from "./state-sensors.ts";

const DATA = "trigger.event.data";

/** Text that means only itself, both to YAML and to the template Home Assistant reads it as. */
const literal = (text: string): string =>
  JSON.stringify(text.replace(/\{(?=[{%#])/gu, "{ ")).replace(
    /[\u007f-\u009f\u2028\u2029\ufeff]/gu,
    " ",
  );

function block(id: string, name: string, sensors: readonly StateSensor[]): readonly string[] {
  return [
    "  - triggers:",
    "      - trigger: event",
    "        event_type: tapboard_state",
    "        event_data:",
    `          id: "${id}"`,
    "    sensor:",
    ...sensors.flatMap((sensor) => {
      const { key, label, number } = sensor;
      const { state, available } = sensorTemplate(sensor, DATA);
      return [
        `      - name: ${literal(`Tapboard ${name} ${label}`)}`,
        `        unique_id: tapboard_${id}_${key}`,
        ...(number === undefined
          ? []
          : [
              `        unit_of_measurement: "${number.unit}"`,
              ...(number.deviceClass === undefined
                ? []
                : [`        device_class: ${number.deviceClass}`]),
              "        state_class: measurement",
            ]),
        `        state: "{{ ${state} }}"`,
        `        availability: "{{ ${available} }}"`,
        "        attributes:",
        `          ${LIVE_STATE_MARKER}: true`,
        `          status: "{{ ${DATA}.status }}"`,
      ];
    }),
  ];
}

/**
 * Sensors that show live state in Home Assistant, to paste into its configuration. Each carries
 * the attribute that keeps Tapboard from reading its own values back.
 */
export function homeAssistantYaml(
  taps: readonly { readonly id: string; readonly tapNumber: number }[],
  equipment: readonly {
    readonly id: string;
    readonly name: string;
    readonly metrics: readonly EquipmentMetric[];
  }[],
): string {
  const lines = [
    ...taps.flatMap(({ id, tapNumber }) => block(id, `Tap ${tapNumber}`, TAP_SENSORS)),
    // Without a sensor or a reading there is nothing to show, and an empty block may not load.
    ...equipment
      .filter(({ metrics }) => metrics.length > 0)
      .flatMap(({ id, name, metrics }) =>
        block(
          id,
          name,
          metrics.map((metric) => EQUIPMENT_SENSORS[metric]),
        ),
      ),
  ];
  return lines.length === 0 ? "" : `${["template:", ...lines].join("\n")}\n`;
}

/** An automation that shows Tapboard's messages on a phone, to paste into its YAML editor. */
export const PHONE_AUTOMATION_YAML = `alias: Tapboard messages
triggers:
  - trigger: event
    event_type: tapboard_event
conditions:
  - condition: template
    value_template: "{{ trigger.event.data.message is defined }}"
actions:
  - action: notify.notify
    data:
      message: "{{ trigger.event.data.message }}"
mode: queued
max: 50
`;
