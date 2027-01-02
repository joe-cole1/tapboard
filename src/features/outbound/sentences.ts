import { calendarDay, zonedParts } from "../../shared/time-zone.ts";
import type {
  EventEnvelope,
  EventType,
  FillEndedData,
  HealthTransitionedData,
  IntegrationStatusChangedData,
  KegEmptySoonData,
  KegLowData,
  PourCompletedData,
} from "../events/types.ts";
import { ML_PER_US_FL_OZ } from "../../shared/forecasting/forecast.ts";
import type { EquipmentCheckId, HealthCheckId } from "../health/types.ts";
import type { MessageNames } from "./messages.ts";

/** A message that arrives later than this says when it happened. */
const LATE_AFTER_MS = 15 * 60_000;
const MONTHS = "Jan Feb Mar Apr May Jun Jul Aug Sep Oct Nov Dec".split(" ");

export interface SentenceSettings {
  /** Everything this destination gets, so that it doesn't read about one thing twice. */
  readonly eventTypes: readonly EventType[];
  readonly timeZone: string;
  /** When the message is sent. */
  readonly now: Date;
}

/** For a caller that knows neither the household nor what else is sent. */
export const DEFAULT_SENTENCE_SETTINGS = (): SentenceSettings => ({
  eventTypes: [],
  timeZone: "UTC",
  now: new Date(),
});

type Moment = "started" | "worse" | "ended";

/** `about` is the Tap with its beer, or the Equipment. */
type Words = (about: string, critical: boolean, data: HealthTransitionedData) => string;

interface CheckWords {
  readonly on: Words;
  readonly off: (about: string) => string;
}

const outside = (what: string, limits: string): CheckWords => ({
  on: (about, critical) =>
    `${critical ? "🔴" : "🟡"} ${about}: the ${what} is ${critical ? "far " : ""}outside its ${limits}.`,
  off: (about) => `✅ ${about}: the ${what} is back within its ${limits}.`,
});

const CHECKS: Readonly<Record<HealthCheckId | EquipmentCheckId, CheckWords>> = {
  low_keg: {
    on: (about, critical) =>
      critical ? `🔴 ${about} is almost empty.` : `🟡 ${about} is running low.`,
    off: (about) => `✅ ${about} is no longer low.`,
  },
  scale_availability: {
    on: (about) => `🔴 ${about}: the scale has stopped sending readings.`,
    off: (about) => `✅ ${about}: the scale is sending readings again.`,
  },
  suspected_leak: {
    on: (about) => `💧 ${about} may be leaking: the level is falling and nobody is pouring.`,
    off: (about) => `✅ ${about}: the level is no longer falling by itself.`,
  },
  slow_leak: {
    on: (about, _critical, { lost_ml: lost }) =>
      lost === undefined
        ? `💧 ${about} may be leaking slowly.`
        : `💧 ${about} may be leaking: it lost ${volumeWords(lost)} overnight, two nights in a row, and nobody poured.`,
    off: (about) => `✅ ${about} lost no beer last night.`,
  },
  serving_temperature: outside("temperature", "normal range"),
  serving_pressure: outside("pressure", "normal range"),
  line_cleaning_due: {
    on: (about, critical) =>
      critical
        ? `🔴 ${about}: line cleaning is long overdue.`
        : `🧽 ${about}: the line is due for cleaning.`,
    off: (about) => `✅ ${about}: the line was cleaned.`,
  },
  equipment_weight: outside("weight", "limits"),
  equipment_percentage: outside("percentage left", "limits"),
  equipment_temperature: outside("temperature", "limits"),
  equipment_pressure: outside("pressure", "limits"),
  equipment_availability: {
    on: (about) => `🔴 ${about} has stopped sending readings.`,
    off: (about) => `✅ ${about} is sending readings again.`,
  },
};

const CONNECTIONS: Readonly<Record<string, string>> = {
  ha: "The Home Assistant connection",
  home_assistant: "The Home Assistant connection",
  webhook: "A webhook connection",
  mqtt: "An MQTT connection",
};

/** A volume in both units, such as "5.1 fl oz (150 mL)". */
export function volumeWords(ml: number): string {
  return `${Number((ml / ML_PER_US_FL_OZ).toFixed(1))} fl oz (${Math.round(ml)} mL)`;
}

const percentWords = (percent: number): string =>
  percent > 0 && percent < 1 ? "less than 1%" : `${Math.round(percent)}%`;

/**
 * What a health event tells. Only a warning that starts, changes between warning and critical, or
 * ends is worth a message; "late" and "settling" are not certain yet.
 */
function momentOf({ state, previous_state: before }: HealthTransitionedData): Moment | null {
  if (state === "active") return before === "active" ? "worse" : "started";
  return state === "healthy" && before === "active" ? "ended" : null;
}

/** Whether there is anything to say about an event to a destination that gets `eventTypes`. */
export function hasSentence(
  { event_type: type, data }: EventEnvelope,
  eventTypes: readonly EventType[],
): boolean {
  if (type !== "health.transitioned") return true;
  const health = data as HealthTransitionedData;
  if (health.check_id === "low_keg" && eventTypes.includes("keg.low")) return false;
  return momentOf(health) !== null;
}

/** What happened, as one sentence for a person, or null when it isn't worth telling. */
export function eventSentence(
  envelope: EventEnvelope,
  names: MessageNames,
  settings: SentenceSettings,
): string | null {
  if (!hasSentence(envelope, settings.eventTypes)) return null;
  const sentence = plainSentence(envelope, names);
  const occurredAt = new Date(envelope.occurred_at);
  const lateMs = settings.now.getTime() - occurredAt.getTime();
  return lateMs > LATE_AFTER_MS ? `${sentence} (${timeWords(occurredAt, settings)})` : sentence;
}

function timeWords(at: Date, { timeZone, now }: SentenceSettings): string {
  const { month, day, hour12, minute, dayPeriod } = zonedParts(at, timeZone);
  const time = `${hour12}:${String(minute).padStart(2, "0")} ${dayPeriod}`;
  const isOlder =
    now.getTime() - at.getTime() >= 86_400_000 ||
    calendarDay(now, timeZone) - calendarDay(at, timeZone) > 1;
  return isOlder ? `${MONTHS[month - 1]} ${day}, ${time}` : time;
}

function plainSentence(envelope: EventEnvelope, names: MessageNames): string {
  const tap = names.tap === null ? null : `Tap ${names.tap.number}`;
  const beer = names.beverage?.name ?? null;
  const about =
    names.equipment?.name ??
    (tap === null ? (beer ?? "A keg") : beer === null ? tap : `${tap} (${beer})`);
  const at = tap === null ? "" : `${tap}: `;
  switch (envelope.event_type) {
    case "fill.assigned":
      return `🛢️ ${at}${beer ?? (at === "" ? "A new keg" : "a new keg")} is now on tap.`;
    case "fill.ended": {
      const { reason } = envelope.data as FillEndedData;
      const what =
        reason === "kicked" ? "was kicked" : reason === "deleted" ? "was deleted" : "is finished";
      return `⚫ ${at}${at === "" ? "The" : "the"} keg${beer === null ? "" : ` of ${beer}`} ${what}.`;
    }
    case "pour.completed": {
      const { volume_ml: volume } = envelope.data as PourCompletedData;
      return `🍺 ${at}${volumeWords(volume)}${beer === null ? "" : ` of ${beer}`} poured.`;
    }
    case "keg.low": {
      const { remaining_percent: left, severity } = envelope.data as KegLowData;
      return severity === "critical"
        ? `🔴 ${about} is almost empty: ${percentWords(left)} left.`
        : `🟡 ${about} is low: ${percentWords(left)} left.`;
    }
    case "keg.empty_soon": {
      const days = Math.round((envelope.data as KegEmptySoonData).days_remaining);
      const when = days < 1 ? "within a day" : `in about ${days} day${days === 1 ? "" : "s"}`;
      return `📅 ${about} will probably be empty ${when}.`;
    }
    case "health.transitioned": {
      const health = envelope.data as HealthTransitionedData;
      const words = CHECKS[health.check_id];
      return momentOf(health) === "ended"
        ? words.off(about)
        : words.on(about, health.severity === "critical", health);
    }
    case "integration.status_changed": {
      const { integration_type: type, state } = envelope.data as IntegrationStatusChangedData;
      const what = CONNECTIONS[type] ?? "A connection";
      const now =
        state === "healthy"
          ? "is working"
          : state === "degraded"
            ? "isn't working"
            : "was turned off";
      return `🔌 ${what} ${now}.`;
    }
  }
}
