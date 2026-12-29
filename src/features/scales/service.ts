import { ApplicationError } from "../../shared/errors.ts";
import type { MappedLevel, SignalService } from "../signals/service.ts";
import type { TapService } from "../taps/service.ts";
import { TELEMETRY_METRICS } from "../telemetry/metrics.ts";
import type { DetectorActorOptions, DetectorService } from "../telemetry/detector-service.ts";
import type { TelemetryService } from "../telemetry/service.ts";
import {
  checkScale,
  readScale,
  type ScaleCheck,
  type ScaleReading,
} from "../../shared/scales/weighing.ts";

const RECENT_READINGS = 20;

/** The scale a Tap uses now, if what it sends is the whole weight of keg and beer. */
export interface Scale {
  readonly tapId: string;
  readonly tapNumber: number;
  readonly tapName: string | null;
  /** The keg on this Tap; a scale without one is free for weighing any keg. */
  readonly kegId: string | null;
  readonly pausedAt: string | null;
  readonly sourceId: string;
  readonly sourceName: string;
  /** Null when the device converts its own numbers, so only the device can correct them. */
  readonly mapping: MappedLevel | null;
  /** Changes with the device or its mapping, so half a check never continues on another one. */
  readonly key: string;
}

export interface ScaleServiceDependencies {
  readonly tapService: Pick<TapService, "listTaps">;
  readonly telemetryService: Pick<
    TelemetryService,
    "freshForMs" | "getSourceById" | "getTapAuthority" | "listLatestReadings" | "listRecentWeights"
  >;
  readonly signalService: Pick<SignalService, "correctLevel" | "levelRow" | "recentInputs">;
  readonly detectorService: Pick<DetectorService, "pauseLevel" | "resumeLevel">;
  readonly clock?: () => Date;
}

const gramsPerUnit = (unit: string): number => TELEMETRY_METRICS.total_weight!.units[unit]!(1);

function conflict(code: string, clientMessage: string): ApplicationError {
  return new ApplicationError({ category: "conflict", code, clientMessage });
}

/** Weighs with the scales Tapboard already gets readings from, and checks whether they are right. */
export class ScaleService {
  readonly #dependencies: ScaleServiceDependencies;
  readonly #clock: () => Date;

  constructor(dependencies: ScaleServiceDependencies) {
    this.#dependencies = dependencies;
    this.#clock = dependencies.clock ?? (() => new Date());
  }

  /** Every Tap's scale, by Tap number. */
  list(): readonly Scale[] {
    const { signalService, tapService, telemetryService } = this.#dependencies;
    return tapService.listTaps().flatMap((tap) => {
      const sourceId = telemetryService.getTapAuthority(tap.id).level?.sourceId;
      if (tap.isRetired || sourceId === undefined) return [];
      const mapping = signalService.levelRow(sourceId, tap.id) ?? null;
      if (
        mapping === null
          ? !this.#sendsWeight(sourceId, tap.tapNumber)
          : mapping.row.metric !== "total_weight"
      )
        return [];
      return [
        {
          tapId: tap.id,
          tapNumber: tap.tapNumber,
          tapName: tap.name,
          kegId: tap.activeAssignment?.kegId ?? null,
          pausedAt: tap.levelPausedAt,
          sourceId,
          sourceName: telemetryService.getSourceById(sourceId)?.name ?? "Scale",
          mapping,
          key: `${sourceId}@${mapping?.revision ?? ""}`,
        },
      ];
    });
  }

  forTap(tapId: string): Scale | undefined {
    return this.list().find((scale) => scale.tapId === tapId);
  }

  /** The scales an empty keg can stand on now: a free Tap's, or that of the Tap it is on. */
  forKeg(kegId: string): readonly Scale[] {
    return this.list().filter((scale) => scale.kegId === null || scale.kegId === kegId);
  }

  /** What a scale shows, in grams. */
  weigh(scale: Scale): ScaleReading {
    const { telemetryService } = this.#dependencies;
    const { mapping } = scale;
    const readings =
      mapping === null
        ? telemetryService
            .listRecentWeights(scale.sourceId, scale.tapId, RECENT_READINGS)
            .map(({ grams, receivedAt }) => ({ atMs: Date.parse(receivedAt), value: grams }))
        : this.#inputs(scale, mapping).map(({ atMs, value }) => ({
            atMs,
            value:
              (value * mapping.row.scale + mapping.row.offset) * gramsPerUnit(mapping.row.unit),
          }));
    return this.#read(scale, readings, 1);
  }

  /** What a scale's device sends, before the mapping converts it; grams without a mapping. */
  readInput(scale: Scale): ScaleReading {
    const { mapping } = scale;
    if (mapping === null) return this.weigh(scale);
    return this.#read(
      scale,
      this.#inputs(scale, mapping),
      mapping.row.scale * gramsPerUnit(mapping.row.unit),
    );
  }

  start(scale: Scale, options: DetectorActorOptions = {}): void {
    if (scale.kegId !== null) this.#dependencies.detectorService.pauseLevel(scale.tapId, options);
  }

  finish(tapId: string, options: DetectorActorOptions = {}): void {
    this.#dependencies.detectorService.resumeLevel(tapId, options);
  }

  /** Two readings from `readInput`, empty and with a known weight on it. */
  check(
    scale: Scale,
    readings: { readonly empty: number; readonly loaded: number; readonly knownG: number },
  ): ScaleCheck | undefined {
    const row = scale.mapping?.row;
    return checkScale({
      ...readings,
      gramsPerUnit: row === undefined ? 1 : gramsPerUnit(row.unit),
      scale: row?.scale ?? 1,
      offset: row?.offset ?? 0,
    });
  }

  correct(
    scale: Scale,
    { scale: factor, offset }: Pick<ScaleCheck, "scale" | "offset">,
    options: DetectorActorOptions = {},
  ): void {
    if (scale.mapping === null)
      throw conflict(
        "scales.no_mapping",
        "This device converts its own numbers. Correct it there.",
      );
    const { actorType, actorId, sessionId } = options;
    this.#dependencies.signalService.correctLevel(
      scale.sourceId,
      scale.tapId,
      { scale: factor, offset, revision: scale.mapping.revision },
      {
        ...(actorType === undefined ? {} : { actorType }),
        ...(actorId === undefined ? {} : { actorId }),
        ...(sessionId === undefined ? {} : { sessionId }),
      },
    );
  }

  /** Before its first reading, a scale may still turn out to send a weight. */
  #sendsWeight(sourceId: string, tapNumber: number): boolean {
    const metrics = this.#dependencies.telemetryService
      .listLatestReadings(sourceId)
      .filter((reading) => reading.tapNumber === tapNumber)
      .map(({ metric }) => metric)
      .filter((metric) => TELEMETRY_METRICS[metric]?.role === "level");
    return metrics.length === 0 || metrics[0] === "total_weight";
  }

  #inputs(scale: Scale, mapping: MappedLevel) {
    return this.#dependencies.signalService.recentInputs(scale.sourceId, mapping.position);
  }

  #read(scale: Scale, readings: Parameters<typeof readScale>[0], perUnit: number): ScaleReading {
    const oldAfterMs = this.#dependencies.telemetryService.freshForMs(scale.tapId);
    return readScale(readings, this.#clock().getTime(), oldAfterMs, perUnit);
  }
}
