/** A message that is too large to send; larger than any receiver Tapboard is meant for wants. */
export const MAX_MESSAGE_BYTES = 16_384;
export const MAX_TEMPLATE_BYTES = 3_072;

export type TemplateKind = "event" | "state";
export type FieldValue = string | number | boolean | null;

interface TemplateField {
  readonly name: string;
  readonly meaning: string;
  /** The templates that can use it. */
  readonly in: readonly TemplateKind[];
}

const EVENT = ["event"] as const;
const STATE = ["state"] as const;
const BOTH = ["event", "state"] as const;

/** Every field a template can use. A new one also needs its value, in `messages.ts`. */
export const TEMPLATE_FIELDS = [
  { name: "event.message", meaning: "What happened, as a sentence for a person", in: EVENT },
  { name: "event.summary", meaning: "What happened, in a few technical words", in: EVENT },
  { name: "event.type", meaning: "The kind of event, such as pour.completed", in: EVENT },
  { name: "event.id", meaning: "The event's own ID", in: EVENT },
  { name: "event.time", meaning: "When it happened (UTC)", in: EVENT },
  { name: "event.volume_ml", meaning: "Pour: volume in mL", in: EVENT },
  { name: "event.volume_l", meaning: "Pour: volume in liters", in: EVENT },
  { name: "event.volume_us_fl_oz", meaning: "Pour: volume in US fluid ounces", in: EVENT },
  { name: "event.remaining_percent", meaning: "Low keg: percent left", in: EVENT },
  { name: "event.threshold_percent", meaning: "Low keg: the limit it went below", in: EVENT },
  { name: "event.days_remaining", meaning: "Empty soon: days left, about", in: EVENT },
  { name: "event.lost_ml", meaning: "Slow leak: mL lost overnight", in: EVENT },
  { name: "event.reason", meaning: "Keg ended: why", in: EVENT },
  { name: "event.check", meaning: "Health warning: the check", in: EVENT },
  { name: "event.state", meaning: "Health warning or connection: its state", in: EVENT },
  { name: "event.severity", meaning: "Health warning: its severity", in: EVENT },
  { name: "event.connection", meaning: "Connection status: the kind of connection", in: EVENT },
  { name: "event.reason_code", meaning: "Connection status: why, as a code", in: EVENT },
  { name: "target", meaning: "tap or equipment", in: STATE },
  { name: "status", meaning: "ok, old, waiting, empty or removed", in: STATE },
  { name: "sent_at", meaning: "When the message was made (UTC)", in: STATE },
  { name: "measured_at", meaning: "When it was measured (UTC)", in: STATE },
  { name: "tap.id", meaning: "The Tap's own ID", in: BOTH },
  { name: "tap.number", meaning: "Tap number", in: BOTH },
  { name: "tap.name", meaning: "Tap name", in: BOTH },
  { name: "beverage.name", meaning: "What is in the keg", in: BOTH },
  { name: "beverage.style", meaning: "Its style", in: BOTH },
  { name: "beverage.abv", meaning: "Its alcohol by volume, in percent", in: BOTH },
  { name: "beverage.mystery", meaning: "true for a Mystery Tap", in: BOTH },
  { name: "level.percent", meaning: "Percent left in the keg", in: STATE },
  { name: "level.volume_ml", meaning: "Volume left in mL", in: STATE },
  { name: "level.volume_l", meaning: "Volume left in liters", in: STATE },
  { name: "level.volume_us_gal", meaning: "Volume left in US gallons", in: STATE },
  { name: "level.capacity_ml", meaning: "Keg size in mL", in: STATE },
  { name: "level.capacity_l", meaning: "Keg size in liters", in: STATE },
  { name: "level.capacity_us_gal", meaning: "Keg size in US gallons", in: STATE },
  { name: "level.servings", meaning: "Servings left", in: STATE },
  { name: "temperature_c", meaning: "Tap or Equipment temperature in °C", in: STATE },
  { name: "temperature_f", meaning: "Tap or Equipment temperature in °F", in: STATE },
  { name: "equipment.id", meaning: "The Equipment's own ID", in: BOTH },
  { name: "equipment.name", meaning: "Equipment name", in: BOTH },
  { name: "equipment.kind", meaning: "co2_tank, fridge or other", in: BOTH },
  { name: "readings.weight_g", meaning: "Equipment weight in grams", in: STATE },
  { name: "readings.weight_kg", meaning: "Equipment weight in kilograms", in: STATE },
  { name: "readings.weight_lb", meaning: "Equipment weight in pounds", in: STATE },
  { name: "readings.percent", meaning: "Equipment percent left", in: STATE },
  { name: "readings.pressure_kpa", meaning: "Equipment pressure in kPa", in: STATE },
  { name: "readings.pressure_psi", meaning: "Equipment pressure in psi", in: STATE },
] as const satisfies readonly TemplateField[];

export type TemplateFieldName = (typeof TEMPLATE_FIELDS)[number]["name"];
/** What each field is for one message; a field that says nothing about it is left out. */
export type TemplateValues = Readonly<Partial<Record<TemplateFieldName, FieldValue>>>;

/** What a destination's templates make, as compact JSON. `null` sends nothing of that kind. */
export interface MessageTemplates {
  readonly event: string | null;
  readonly state: string | null;
  /** Some services refuse `null`. */
  readonly omitEmpty: boolean;
}

export const NO_TEMPLATES: MessageTemplates = { event: null, state: null, omitEmpty: false };

const PLACEHOLDER = /\{\{\s*([a-z][a-z0-9_.]*)\s*\}\}/gu;
const ONLY_PLACEHOLDER = /^\{\{\s*([a-z][a-z0-9_.]*)\s*\}\}$/u;
const MAX_DEPTH = 16;

/** Why a template can't be used, as a sentence for the person who wrote it. */
export class TemplateProblem extends Error {}

/** A template as compact JSON; `null` for an empty one. Throws a `TemplateProblem`. */
export function parseTemplate(text: string, kind: TemplateKind): string | null {
  if (text.trim() === "") return null;
  if (Buffer.byteLength(text, "utf8") > MAX_TEMPLATE_BYTES * 2)
    throw new TemplateProblem(`is longer than ${MAX_TEMPLATE_BYTES / 1024} KB`);
  let value: unknown;
  try {
    value = JSON.parse(text) as unknown;
  } catch {
    throw new TemplateProblem(
      'is not valid JSON. Put every field in quotes, like "{{tap.number}}", and check the commas',
    );
  }
  if (typeof value !== "object" || value === null)
    throw new TemplateProblem("must be a JSON object, like { }, or a list, like [ ]");
  check(value, kind, 1);
  const compact = JSON.stringify(value);
  if (Buffer.byteLength(compact, "utf8") > MAX_TEMPLATE_BYTES)
    throw new TemplateProblem(`is longer than ${MAX_TEMPLATE_BYTES / 1024} KB`);
  return compact;
}

function check(value: unknown, kind: TemplateKind, depth: number): void {
  if (depth > MAX_DEPTH) throw new TemplateProblem(`is nested more than ${MAX_DEPTH} levels deep`);
  if (typeof value === "string") {
    for (const [, name] of value.matchAll(PLACEHOLDER)) {
      const field = TEMPLATE_FIELDS.find((candidate) => candidate.name === name);
      if (field === undefined)
        throw new TemplateProblem(`uses {{${name}}}, which isn't one of the fields below`);
      if (!(field.in as readonly TemplateKind[]).includes(kind))
        throw new TemplateProblem(
          `uses {{${name}}}, which only ${kind === "event" ? "live state" : "an event"} has`,
        );
    }
    if (value.replace(PLACEHOLDER, "").includes("{{"))
      throw new TemplateProblem(
        "has a {{ that isn't a field. Templates can only fill in fields, like {{tap.number}}",
      );
  } else if (typeof value === "number") {
    if (Number.isInteger(value) && !Number.isSafeInteger(value))
      throw new TemplateProblem("has a number that is too long. Put it in quotes");
  } else if (typeof value === "object" && value !== null) {
    if (!Array.isArray(value) && Object.keys(value).some((key) => key.includes("{{")))
      throw new TemplateProblem("has a field in a name. Fields can only be values");
    for (const item of Object.values(value)) check(item, kind, depth + 1);
  }
}

/**
 * The message a template makes. It is filled after it was read as JSON, and only once, so a name
 * can't break the JSON or be taken for a field.
 */
export function fillTemplate(template: string, values: TemplateValues, omitEmpty: boolean): string {
  const valueOf = (name: string): FieldValue => values[name as TemplateFieldName] ?? null;
  const isEmpty = (value: unknown): boolean => {
    const name = typeof value === "string" ? ONLY_PLACEHOLDER.exec(value)?.[1] : undefined;
    return name !== undefined && valueOf(name) === null;
  };
  const fill = (value: unknown): unknown => {
    if (typeof value === "string") {
      const only = ONLY_PLACEHOLDER.exec(value)?.[1];
      if (only !== undefined) return valueOf(only);
      return value.replace(PLACEHOLDER, (_match, name: string) => String(valueOf(name) ?? ""));
    }
    if (Array.isArray(value)) return value.map(fill);
    if (typeof value !== "object" || value === null) return value;
    return Object.fromEntries(
      Object.entries(value)
        .filter(([, item]) => !(omitEmpty && isEmpty(item)))
        .map(([key, item]) => [key, fill(item)]),
    );
  };
  const message = JSON.stringify(fill(JSON.parse(template) as unknown));
  if (Buffer.byteLength(message, "utf8") > MAX_MESSAGE_BYTES)
    throw new RangeError("The finished message is too large");
  return message;
}

/** Templates to begin with. A new service needs a template here at most, never code. */
export const STARTING_TEMPLATES = [
  {
    key: "text",
    label: "One line of text",
    note: null,
    event: { text: "{{event.message}}" },
    state: { text: "Tap {{tap.number}}: {{beverage.name}}, {{level.percent}}% left" },
    omitEmpty: false,
  },
  {
    key: "ntfy",
    label: "ntfy",
    note: "Use the address of your ntfy server without the topic, such as https://ntfy.sh, and put your own topic in the template.",
    event: { topic: "my-taproom", title: "Tapboard", message: "{{event.message}}" },
    state: null,
    omitEmpty: false,
  },
  {
    key: "gotify",
    label: "Gotify",
    note: "Use your Gotify address with /message at the end, and add your app token as a secret header named X-Gotify-Key.",
    event: { title: "Tapboard", message: "{{event.message}}", priority: 5 },
    state: null,
    omitEmpty: false,
  },
  {
    key: "values",
    label: "All values of a Tap",
    note: null,
    event: {
      event: "{{event.type}}",
      time: "{{event.time}}",
      tap: "{{tap.number}}",
      beverage: "{{beverage.name}}",
      volume_ml: "{{event.volume_ml}}",
    },
    state: {
      tap: "{{tap.number}}",
      status: "{{status}}",
      beverage: "{{beverage.name}}",
      style: "{{beverage.style}}",
      abv: "{{beverage.abv}}",
      percent: "{{level.percent}}",
      volume_ml: "{{level.volume_ml}}",
      temperature_c: "{{temperature_c}}",
      measured_at: "{{measured_at}}",
    },
    omitEmpty: false,
  },
  {
    key: "brewfather",
    label: "Brewfather Custom Stream",
    note: "Brewfather ignores messages that come sooner than 15 minutes after the last one for the same Tap. Under Live state, set the shortest gap to 900 seconds.",
    event: null,
    state: {
      name: "Tap {{tap.number}}",
      volume: "{{level.volume_l}}",
      volume_unit: "L",
      max_volume: "{{level.capacity_l}}",
      percentage: "{{level.percent}}",
      temp: "{{temperature_c}}",
    },
    omitEmpty: true,
  },
] as const;

/** Whether a template for events shows the sentence, so an event without one isn't worth sending. */
export function usesMessage(template: string): boolean {
  return [...template.matchAll(PLACEHOLDER)].some(([, name]) => name === "event.message");
}
