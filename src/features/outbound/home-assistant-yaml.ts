import type { EquipmentMetric } from "../equipment/types.ts";
import { LIVE_STATE_MARKER } from "./transports/home-assistant.ts";

interface Sensor {
  readonly key: string;
  readonly label: string;
  /** A Jinja expression for the value, and what must hold for there to be one. */
  readonly state: string;
  readonly available: string;
  readonly settings: readonly string[];
}

const DATA = "trigger.event.data";
/** Null for something that was removed, so never read a value from it directly. */
const part = (name: string, key: string): string => `(${DATA}.${name} or {}).get('${key}')`;

function number(
  key: string,
  label: string,
  value: string,
  settings: readonly string[],
  divideBy = 1,
): Sensor {
  return {
    key,
    label,
    state: divideBy === 1 ? value : `((${value} or 0) / ${divideBy}) | round(2)`,
    available: `${value} is number`,
    settings: [...settings, "state_class: measurement"],
  };
}

const PERCENT = ['unit_of_measurement: "%"'];
const CELSIUS = ['unit_of_measurement: "°C"', "device_class: temperature"];

const TAP_SENSORS: readonly Sensor[] = [
  number("level", "level", part("level", "percent"), PERCENT),
  number(
    "volume",
    "volume left",
    part("level", "volume_ml"),
    ['unit_of_measurement: "L"', "device_class: volume_storage"],
    1_000,
  ),
  number("temperature", "temperature", `${DATA}.get('temperature_c')`, CELSIUS),
  {
    key: "beverage",
    label: "beverage",
    state: `(${part("beverage", "name")} or '')[:255]`,
    available: `${part("beverage", "name")} is string`,
    settings: [],
  },
];

const EQUIPMENT_SENSORS: Readonly<Record<EquipmentMetric, Sensor>> = {
  total_weight: number(
    "weight",
    "weight",
    part("readings", "weight_g"),
    ['unit_of_measurement: "kg"', "device_class: weight"],
    1_000,
  ),
  fill_percentage: number("level", "level", part("readings", "percent"), PERCENT),
  temperature: number("temperature", "temperature", part("readings", "temperature_c"), CELSIUS),
  pressure: number("pressure", "pressure", part("readings", "pressure_kpa"), [
    'unit_of_measurement: "kPa"',
    "device_class: pressure",
  ]),
};

/** Text that means only itself, both to YAML and to the template Home Assistant reads it as. */
const literal = (text: string): string =>
  JSON.stringify(text.replace(/\{(?=[{%#])/gu, "{ ")).replace(
    /[\u007f-\u009f\u2028\u2029\ufeff]/gu,
    " ",
  );

function block(id: string, name: string, sensors: readonly Sensor[]): readonly string[] {
  return [
    "  - triggers:",
    "      - trigger: event",
    "        event_type: tapboard_state",
    "        event_data:",
    `          id: "${id}"`,
    "    sensor:",
    ...sensors.flatMap(({ key, label, state, available, settings }) => [
      `      - name: ${literal(`Tapboard ${name} ${label}`)}`,
      `        unique_id: tapboard_${id}_${key}`,
      ...settings.map((setting) => `        ${setting}`),
      `        state: "{{ ${state} }}"`,
      `        availability: "{{ ${available} }}"`,
      "        attributes:",
      `          ${LIVE_STATE_MARKER}: true`,
      `          status: "{{ ${DATA}.status }}"`,
    ]),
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
