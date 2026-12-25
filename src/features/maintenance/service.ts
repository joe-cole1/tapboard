import type { DatabaseConnection } from "../../infrastructure/database/connection.ts";
import { ApplicationError } from "../../shared/errors.ts";
import { calendarDate, noonOn } from "../../shared/time-zone.ts";
import type { DisplaySettingsService } from "../display/service.ts";
import type { FillService } from "../fills/service.ts";
import type { HealthService } from "../health/service.ts";
import type { HealthMaintenanceType } from "../health/types.ts";
import type { KegService } from "../kegs/service.ts";
import type { TapService } from "../taps/service.ts";

/** How a cleaned keg is stored; the Keg's form takes any words, so only this one counts. */
export const KEG_CLEANED = "Cleaned";
/** A second press or a repeated message this soon is the same cleaning. */
const REPEAT_MS = 10 * 60_000;

export interface MaintenanceActor {
  readonly actorType: "admin" | "machine";
  readonly actorId?: string;
  readonly sessionId?: string;
}

interface MaintenanceDetails {
  readonly notes?: string | null;
  /** A day (YYYY-MM-DD) in the household's time zone; today when left out. */
  readonly day?: string | undefined;
  /** For buttons and keys, where the same thing twice is a mistake. A form means what it says. */
  readonly skipRepeats?: boolean;
}

export interface UncleanedKeg {
  readonly beverageName: string;
  readonly since: string;
}

export interface MaintenanceServiceDependencies {
  readonly database: DatabaseConnection;
  readonly displayService: Pick<DisplaySettingsService, "getSettings">;
  readonly fillService: Pick<FillService, "getFill">;
  readonly healthService: Pick<HealthService, "recordMaintenance" | "wasMaintainedSince">;
  readonly kegService: Pick<KegService, "getKeg" | "listUncleaned" | "recordMaintenance">;
  readonly tapService: Pick<TapService, "listTaps">;
  readonly clock?: () => Date;
}

const invalidDay = (clientMessage: string): ApplicationError =>
  new ApplicationError({
    category: "validation",
    code: "maintenance.invalid_day",
    clientMessage,
    details: { field: "performedOn" },
  });

/** Logs what was cleaned, the same way from Admin, a phone button or a key. */
export class MaintenanceService {
  readonly #dependencies: MaintenanceServiceDependencies;
  readonly #clock: () => Date;

  constructor(dependencies: MaintenanceServiceDependencies) {
    this.#dependencies = dependencies;
    this.#clock = dependencies.clock ?? (() => new Date());
  }

  /** Logs one Tap's line, or every line that is still in use, or none of them. */
  logLines(
    /** A Tap's ID, or "all". */
    target: string,
    maintenanceType: HealthMaintenanceType,
    details: MaintenanceDetails,
    { actorType, ...actor }: MaintenanceActor,
  ): { readonly logged: readonly string[]; readonly repeated: readonly string[] } {
    const { database, healthService, tapService } = this.#dependencies;
    const now = this.#clock();
    const performedAt = this.#performedAt(details.day, now);
    const tapIds =
      target === "all"
        ? tapService
            .listTaps()
            .filter((tap) => !tap.isRetired)
            .map((tap) => tap.id)
        : [target];
    return database.withTransaction(() => {
      const logged: string[] = [];
      const repeated: string[] = [];
      for (const tapId of tapIds) {
        if (
          details.skipRepeats === true &&
          healthService.wasMaintainedSince(
            tapId,
            maintenanceType,
            new Date(now.getTime() - REPEAT_MS),
          )
        ) {
          repeated.push(tapId);
          continue;
        }
        healthService.recordMaintenance(
          tapId,
          {
            maintenanceType,
            notes: details.notes ?? null,
            ...(performedAt === null ? {} : { performedAt: performedAt.toISOString() }),
          },
          // A line's records know no machines; the key's ID says which one it was.
          { ...actor, actorType: actorType === "machine" ? "system" : actorType, now: () => now },
        );
        logged.push(tapId);
      }
      return { logged, repeated };
    });
  }

  /** Logs work on a keg. Returns false for a repeat that was skipped. */
  logKeg(
    kegId: string,
    maintenanceType: string,
    details: MaintenanceDetails,
    actor: MaintenanceActor,
  ): boolean {
    const { database, kegService } = this.#dependencies;
    const now = this.#clock();
    const day = this.#performedAt(details.day, now);
    return database.withTransaction(() => {
      if (
        details.skipRepeats === true &&
        // Unless it was kicked since: then it needs this one.
        !kegService.listUncleaned().some((keg) => keg.kegId === kegId) &&
        kegService
          .getKeg(kegId)
          .maintenanceHistory.some(
            (record) =>
              record.maintenanceType.toLowerCase() === maintenanceType.toLowerCase() &&
              Date.parse(record.recordedAt) > now.getTime() - REPEAT_MS,
          )
      )
        return false;
      kegService.recordMaintenance(
        kegId,
        {
          maintenanceType,
          notes: details.notes ?? null,
          ...(day === null
            ? {}
            : { recordedAt: this.#afterKick(kegId, day, details.day!).toISOString() }),
        },
        { ...actor, now: () => now },
      );
      return true;
    });
  }

  /** Empty kegs that held a beer since they were last logged as cleaned, by keg. */
  uncleanedKegs(): ReadonlyMap<string, UncleanedKeg> {
    const { fillService, kegService } = this.#dependencies;
    return new Map(
      kegService
        .listUncleaned()
        .map(({ kegId, fillId, since }) => [
          kegId,
          { beverageName: fillService.getFill(fillId).beverageName, since },
        ]),
    );
  }

  /** Noon for an earlier day, because nobody remembers the hour; null for now. */
  #performedAt(day: string | undefined, now: Date): Date | null {
    if (day === undefined || day === "") return null;
    const { timeZone } = this.#dependencies.displayService.getSettings();
    const noon = noonOn(day, timeZone);
    if (noon === null) throw invalidDay("Choose a day.");
    const today = calendarDate(now, timeZone);
    if (day > today) throw invalidDay("Choose today or an earlier day.");
    return day === today ? null : noon;
  }

  /** A keg kicked in the evening and cleaned that same day was cleaned after the kick. */
  #afterKick(kegId: string, noon: Date, day: string): Date {
    const { kegService, displayService } = this.#dependencies;
    const since = kegService.listUncleaned().find((keg) => keg.kegId === kegId)?.since;
    if (since === undefined) return noon;
    const kicked = new Date(since);
    return calendarDate(kicked, displayService.getSettings().timeZone) === day && kicked > noon
      ? kicked
      : noon;
  }
}
