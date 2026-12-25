import type { DatabaseExecutor } from "../../infrastructure/database/connection.ts";
import { ApplicationError } from "../../shared/errors.ts";
import { calendarDate, calendarDay, noonOn } from "../../shared/time-zone.ts";
import { appendActivity } from "../activity/operations.ts";
import {
  brewingDaysText,
  BREWING_STAGES,
  BREWING_STAGE_LABELS,
  compareBrewing,
  currentBrewingStage,
  type BrewingStage,
  type CurrentBrewingStage,
} from "./brewing-stage.ts";
import { readBeverage } from "./repository.ts";
import {
  clearBrewingStatus,
  listBrewingRecords,
  readBrewing,
  saveBrewingStatus,
  saveBrewingVisibility,
  type Brewing,
  type BrewingRecord,
} from "./repositories/brewing.ts";
import type { BeverageService } from "./service.ts";
import type { BeverageActorOptions } from "./types.ts";

/** The status that stands for a stage chosen by hand. */
const STAGE_STATUS: Readonly<Record<BrewingStage, string>> = {
  conditioning: "Conditioning",
  cold_crashing: "Cold crashing",
  fermenting: "Fermenting",
};

/** One batch as guests see it: words only, without IDs, dates or temperatures. */
export interface PublicBrewingItem {
  readonly name: string;
  readonly style: string | null;
  readonly days: string | null;
}

export interface PublicBrewingGroup {
  readonly label: string;
  readonly items: readonly PublicBrewingItem[];
}

export type BrewingStageSwitches = Readonly<Record<BrewingStage, boolean>>;

/** Why guests don't see a batch, whatever the switches say. */
export type BrewingAbsence = "hidden" | "served" | "deleted";

export interface AdminBrewingItem {
  readonly beverageId: string;
  readonly name: string;
  readonly style: string | null;
  readonly stage: BrewingStage;
  readonly days: string | null;
  readonly mystery: boolean;
  readonly absence: BrewingAbsence | null;
}

export interface AdminBrewingOverview {
  readonly brewing: readonly AdminBrewingItem[];
  /** Completed on Brewfather and never in a keg, the latest first. */
  readonly readyToKeg: readonly { readonly beverageId: string; readonly name: string }[];
}

/** What the operator decides about a beverage before it is in a keg. */
export interface BrewingChoices {
  readonly hidden: boolean;
  readonly mystery: boolean;
  /** Only for beverages without Brewfather. */
  readonly stage: BrewingStage | null;
  /** The household's calendar date, YYYY-MM-DD. */
  readonly since: string | null;
}

export interface BrewingView {
  readonly choices: BrewingChoices;
  /** Changes when the operator's choices do, and not when a sync brings news. */
  readonly revision: string;
  readonly status: string | null;
  readonly current: (CurrentBrewingStage & { readonly days: string | null }) | null;
}

export interface BrewingServiceOptions {
  readonly beverageService: Pick<BeverageService, "getBeverage">;
  readonly timeZone: () => string;
  readonly now?: () => Date;
}

const invalid = (field: string, clientMessage: string) =>
  new ApplicationError({
    category: "validation",
    code: "beverage.brewing_invalid",
    clientMessage,
    details: { field },
  });

export class BrewingService {
  readonly #database: DatabaseExecutor;
  readonly #beverages: Pick<BeverageService, "getBeverage">;
  readonly #timeZone: () => string;
  readonly #now: () => Date;

  constructor(database: DatabaseExecutor, options: BrewingServiceOptions) {
    this.#database = database;
    this.#beverages = options.beverageService;
    this.#timeZone = options.timeZone;
    this.#now = options.now ?? (() => new Date());
  }

  /** The groups of the bottom line that are switched on and have something to show. */
  listPublic(shown: BrewingStageSwitches): readonly PublicBrewingGroup[] {
    const entries = this.#entries().filter(
      ({ record, current }) => shown[current.stage] && this.#absence(record) === null,
    );
    return BREWING_STAGES.flatMap((stage) => {
      const items = entries
        .filter(({ current }) => current.stage === stage)
        .flatMap(({ record, current }) => {
          const days = brewingDaysText(current);
          // A keg that is already a mystery must not be named by its batch.
          if (record.mystery || record.mysteryKeg)
            return [{ name: "Mystery beer", style: null, days }];
          const beverage = this.#beverages.getBeverage(record.beverageId)?.effectivePresentation;
          return beverage ? [{ name: beverage.name, style: beverage.style, days }] : [];
        });
      return items.length === 0 ? [] : [{ label: BREWING_STAGE_LABELS[stage], items }];
    });
  }

  /** Everything underway, with real names, for the Beverages page. */
  getOverview(): AdminBrewingOverview {
    const named = (beverageId: string) =>
      this.#beverages.getBeverage(beverageId)?.effectivePresentation;
    return {
      brewing: this.#entries().flatMap(({ record, current }) => {
        const absence = this.#absence(record);
        const beverage = named(record.beverageId);
        // Once served it is a beer like any other, and no longer something to follow here.
        if (beverage === undefined || absence === "served") return [];
        return [
          {
            beverageId: record.beverageId,
            name: beverage.name,
            style: beverage.style,
            stage: current.stage,
            days: brewingDaysText(current),
            mystery: record.mystery || record.mysteryKeg,
            absence,
          },
        ];
      }),
      readyToKeg: listBrewingRecords(this.#database)
        .filter(
          (record) =>
            record.status === "Completed" &&
            record.linked &&
            !record.everFilled &&
            !record.deletedAtSource,
        )
        .sort((left, right) => (right.since ?? "").localeCompare(left.since ?? ""))
        .flatMap(({ beverageId }) => {
          const beverage = named(beverageId);
          return beverage ? [{ beverageId, name: beverage.name }] : [];
        }),
    };
  }

  get(beverageId: string): BrewingView {
    const beverage = this.#requireBeverage(beverageId);
    const brewing = readBrewing(this.#database, beverageId);
    const choices = this.#choices(brewing, beverage.ownershipType === "brewfather");
    const current = brewing ? currentBrewingStage(brewing, this.#now(), this.#timeZone()) : null;
    return {
      choices,
      revision: [
        choices.hidden ? "hidden" : "shown",
        choices.mystery ? "mystery" : "named",
        choices.stage ?? "none",
        choices.since ?? "none",
      ].join("."),
      status: brewing?.status ?? null,
      current: current && { ...current, days: brewingDaysText(current) },
    };
  }

  /** Saves the operator's choices; a page that shows older ones is refused. */
  save(
    beverageId: string,
    expectedRevision: string,
    input: BrewingChoices,
    actor: BeverageActorOptions = {},
  ): BrewingView {
    const now = (actor.now ?? this.#now)();
    const nowIso = now.toISOString();
    return this.#database.withTransaction(() => {
      const previous = this.get(beverageId);
      const linked = this.#requireBeverage(beverageId).ownershipType === "brewfather";
      const stage = linked ? null : input.stage;
      const today = calendarDate(now, this.#timeZone());
      // Another stage with the date of the one before it starts today.
      const kept = stage !== previous.choices.stage && input.since === previous.choices.since;
      const since = stage === null ? null : kept ? today : (input.since ?? today);
      const start = since === null ? null : noonOn(since, this.#timeZone());
      if (since !== null && start === null)
        throw invalid("since", "Enter the start as a date, such as 2026-12-24.");
      if (
        start !== null &&
        calendarDay(start, this.#timeZone()) > calendarDay(now, this.#timeZone())
      )
        throw invalid("since", "The start can't be in the future.");
      const { choices } = previous;
      if (
        choices.hidden === input.hidden &&
        choices.mystery === input.mystery &&
        choices.stage === stage &&
        choices.since === since
      )
        return previous;
      if (previous.revision !== expectedRevision)
        throw new ApplicationError({
          category: "conflict",
          code: "beverage.brewing_changed",
          clientMessage: "These settings changed in another window. Check them and save again.",
        });
      saveBrewingVisibility(this.#database, beverageId, input, nowIso);
      if (choices.stage !== stage || choices.since !== since) {
        if (stage === null) clearBrewingStatus(this.#database, beverageId, nowIso);
        else
          saveBrewingStatus(
            this.#database,
            beverageId,
            { status: STAGE_STATUS[stage], since: start!.toISOString(), steps: [] },
            nowIso,
          );
      }
      appendActivity(this.#database, {
        category: "domain",
        action: "entity_changed",
        actorType: actor.actorType ?? "admin",
        ...(actor.actorId === undefined ? {} : { actorId: actor.actorId }),
        ...(actor.sessionId === undefined ? {} : { sessionId: actor.sessionId }),
        entityType: "beverage",
        entityId: beverageId,
        details: { change: "brewing_updated" },
        occurredAt: nowIso,
      });
      return this.get(beverageId);
    });
  }

  #requireBeverage(beverageId: string) {
    const beverage = readBeverage(this.#database, beverageId);
    if (beverage === undefined)
      throw new ApplicationError({
        category: "not_found",
        code: "beverage.not_found",
        clientMessage: "Beverage was not found.",
      });
    return beverage;
  }

  #choices(brewing: Brewing | undefined, linked: boolean): BrewingChoices {
    const stage = linked
      ? undefined
      : BREWING_STAGES.find((candidate) => STAGE_STATUS[candidate] === brewing?.status);
    return {
      hidden: brewing?.hidden ?? false,
      mystery: brewing?.mystery ?? false,
      stage: stage ?? null,
      since:
        stage === undefined || !brewing?.since
          ? null
          : calendarDate(new Date(brewing.since), this.#timeZone()),
    };
  }

  #entries(): { readonly record: BrewingRecord; readonly current: CurrentBrewingStage }[] {
    const now = this.#now();
    const timeZone = this.#timeZone();
    return listBrewingRecords(this.#database)
      .flatMap((record) => {
        const current = currentBrewingStage(record, now, timeZone);
        return current ? [{ record, current }] : [];
      })
      .sort((left, right) => compareBrewing(left.current, right.current));
  }

  #absence(record: BrewingRecord): BrewingAbsence | null {
    if (record.linked && record.deletedAtSource) return "deleted";
    // The same beer can be brewed again by hand while its last keg is still on a Tap.
    if (
      record.servedFillDate !== null &&
      (record.linked ||
        record.since === null ||
        record.servedFillDate >= calendarDate(new Date(record.since), this.#timeZone()))
    )
      return "served";
    return record.hidden ? "hidden" : null;
  }
}
