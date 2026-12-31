import { redirect } from "../../../infrastructure/http/html.ts";
import { reportFailure } from "../../../infrastructure/diagnostics.ts";
import type {
  FilledKegSummary,
  FilledKegView,
  KegRoomView,
  NewFilledKegView,
  PourHistoryView,
} from "../../../shared/web/admin-keg-room.ts";
import { ApplicationError } from "../../../shared/errors.ts";
import { calendarDate } from "../../../shared/time-zone.ts";
import type { PublicTapCardView } from "../../dashboard/types.ts";
import { fillDeletionConfirmationLabel } from "../../fills/service.ts";
import type { AdminFillView } from "../../fills/types.ts";
import {
  decodeForecastHistoryCursor,
  type ForecastHistoryCursor,
} from "../../forecasting/forecast-validation.ts";
import { beverageDisplayColor, getVesselDescriptor } from "../../story/vessels.ts";
import type {
  RegisterKegRoomMutationsDependencies,
  RegisterKegRoomPagesDependencies,
} from "../contracts.ts";
import { ratingsTable } from "../rating-presentation.ts";
import { boundedAdminString, safeVesselForDisplay } from "./beverage-presentation.ts";
import { deletionImpactSentence, fillDeletionBlockers } from "./blockers.ts";
import { actor, requestUrl, type AdminContext } from "./context.ts";
import { invalidForm, nullable } from "./forms.ts";
import {
  registerAdminAction,
  registerAdminGet,
  validationFieldsFor,
  type AdminAutosaveSpec,
} from "./http.ts";
import { adminTabs } from "./layout.ts";
import { adminFillPageHref, adminFillPageQueryFromRequest } from "./list-query.ts";
import {
  dateLabel,
  filterForm,
  fillStateLabel,
  pourHistoryEntry,
  timestampLabel,
} from "./presentation.ts";
import { sendAdminShell } from "./shell.ts";
import { safePublicTapCards } from "./tap-presentation.ts";
import { registerFollowUpAction, registerFormAction, registerView } from "./views.ts";

type Form = Readonly<Record<string, string>>;
type Params = Readonly<Record<string, string>>;

const POUR_HISTORY_PAGE_SIZE = 25;
const KEG_ROOM = "/admin/keg-room";
const SECTIONS = [
  { id: "available", title: "Available", state: "available" },
  { id: "on-deck", title: "On Deck", state: "on_deck" },
  { id: "on-tap", title: "On Tap", state: "on_tap" },
  { id: "history", title: "History", state: "ended" },
] as const;

const filledKegPath = (id: string | undefined): string =>
  `${KEG_ROOM}/fills/${encodeURIComponent(id ?? "")}`;
const filledKegPage = (params: Params): string => filledKegPath(params.id);
const kegLabel = (number: number, label: string | null): string =>
  `Keg ${number}${label ? ` — ${label}` : ""}`;

/** One page of a Fill's pours, newest first, paged by the forecast history cursor. */
function pourHistory(
  dependencies: RegisterKegRoomPagesDependencies,
  fillId: string,
  requested: string | null,
): PourHistoryView {
  let cursor: ForecastHistoryCursor | undefined;
  let cursorRejected = false;
  try {
    cursor = requested === null ? undefined : decodeForecastHistoryCursor(requested);
  } catch {
    // A stale or edited link falls back to the newest pours instead of failing the page.
    cursorRejected = true;
  }
  try {
    const display = dependencies.displayService.getSettings();
    const unitSystem = display.unitSystem === "metric" ? "metric" : "us";
    const page = dependencies.forecastService.getPourHistory(fillId, {
      limit: POUR_HISTORY_PAGE_SIZE,
      ...(cursor === undefined ? {} : { cursor }),
    });
    const now = new Date().toISOString();
    return {
      available: true,
      cursorRejected,
      entries: page.pours.map((pour) => {
        const { volumeLabels, ...entry } = pourHistoryEntry(
          { volumeMl: pour.canonicalVolumeMl, completedAt: pour.completedAt },
          now,
          display.timeZone,
        );
        return { ...entry, volumeLabel: volumeLabels[unitSystem] };
      }),
      isFirstPage: cursor === undefined,
      olderHref:
        page.nextCursor === null
          ? null
          : `${filledKegPath(fillId)}?pours=${encodeURIComponent(page.nextCursor)}#pour-history`,
    };
  } catch (error) {
    reportFailure(error, {
      operation: "admin.fill.pour_history",
      ...(dependencies.logger ? { logger: dependencies.logger } : {}),
    });
    // One message only: with no history to show, whether the link was valid does not matter.
    return {
      available: false,
      cursorRejected: false,
      entries: [],
      isFirstPage: true,
      olderHref: null,
    };
  }
}

/** What a Filled Keg still needs, as an empty state that links to it; null when nothing is missing. */
function missingForFill(noBeverage: boolean, noKeg: boolean): NewFilledKegView["missing"] {
  if (!noBeverage && !noKeg) return null;
  return {
    title: noBeverage && noKeg ? "Add a beverage and a Keg first" : "Almost ready",
    text: [
      ...(noBeverage ? ["A Filled Keg needs a beverage."] : []),
      ...(noKeg ? ["There is no empty Keg to fill."] : []),
    ].join(" "),
    actions: [
      ...(noBeverage
        ? [{ label: "Add beverage", href: "/admin/beverages/new", primary: true }]
        : []),
      ...(noKeg
        ? [{ label: "Add Keg", href: "/admin/keg-room/kegs/new", primary: !noBeverage }]
        : []),
    ],
  };
}

function newFilledKegView(
  dependencies: RegisterKegRoomPagesDependencies,
  chosenKegId: string | null,
): NewFilledKegView {
  const occupied = new Set(
    dependencies.fillService
      .listFills()
      .filter((fill) => fill.state !== "ended")
      .map((fill) => fill.kegId),
  );
  const beverages = dependencies.beverageService
    .listBeverages()
    .map((item) => ({ id: item.beverage.id, name: item.effectivePresentation.name }));
  const kegs = dependencies.kegService
    .listKegs({ isActive: true })
    .filter((keg) => !occupied.has(keg.id))
    .map((keg) => ({ id: keg.id, label: kegLabel(keg.kegNumber, keg.label) }));
  return {
    beverages,
    kegs,
    chosenKegId,
    today: calendarDate(new Date(), dependencies.displayService.getSettings().timeZone),
    missing: missingForFill(beverages.length === 0, kegs.length === 0),
  };
}

function kegRoomView(
  dependencies: RegisterKegRoomPagesDependencies,
  requested: ReturnType<typeof adminFillPageQueryFromRequest>,
): KegRoomView {
  const page = dependencies.fillService.listAdminPage(requested);
  const publicCards = safePublicTapCards(dependencies.dashboardService, dependencies.logger);
  const fills = page.items.map((fill) => filledKegSummary(fill, publicCards));
  const isHistory = requested.state === "ended";
  return {
    documentTitle: isHistory ? "History · Keg Room" : "Keg Room",
    tabs: adminTabs("keg-room", isHistory ? `${KEG_ROOM}?state=ended` : KEG_ROOM),
    filter: filterForm({
      action: KEG_ROOM,
      label: "Find a Filled Keg",
      search: { value: requested.q, placeholder: "Beverage, Keg, or Tap" },
      selects: [
        {
          name: "state",
          label: "Show",
          value: requested.state,
          defaultValue: "active",
          options: [
            { value: "active", label: "In use" },
            { value: "available", label: "Available" },
            { value: "on_deck", label: "On Deck" },
            { value: "on_tap", label: "On Tap" },
            { value: "ended", label: "History" },
            { value: "all", label: "All" },
          ],
        },
        {
          name: "sort",
          label: "Sort",
          value: requested.sort,
          defaultValue: "state",
          options: [
            { value: "state", label: "Where it is" },
            { value: "name", label: "Beverage" },
            { value: "fill_date", label: "Fill date" },
            { value: "keg", label: "Keg number" },
            { value: "updated", label: "Recently updated" },
          ],
        },
      ],
    }),
    // Ended Filled Kegs are left out unless the operator asks for history.
    sections: SECTIONS.filter(
      ({ state }) =>
        page.state === state ||
        page.state === "all" ||
        (page.state === "active" && state !== "ended"),
    ).map(({ id, title, state }) => ({
      id,
      title,
      fills: fills.filter((fill) => fill.state === state),
    })),
    pagination: {
      total: page.total,
      page: page.page,
      pageCount: page.pageCount,
      previousHref: page.page > 1 ? adminFillPageHref(requested, page.page - 1) : null,
      nextHref: page.page < page.pageCount ? adminFillPageHref(requested, page.page + 1) : null,
    },
  };
}

function filledKegView(
  dependencies: RegisterKegRoomPagesDependencies,
  id: string,
  pours: string | null,
): FilledKegView {
  const fill = dependencies.fillService.getFill(id);
  const isEnded = fill.state === "ended";
  const taps = isEnded ? [] : dependencies.tapService.listTaps();
  const tap = taps.find((item) => item.activeAssignment?.fillId === fill.id);
  const summary = filledKegSummary(
    tap === undefined ? fill : { ...fill, tapId: tap.id, tapNumber: tap.tapNumber },
    safePublicTapCards(dependencies.dashboardService, dependencies.logger),
  );
  const tapLabel = (item: (typeof taps)[number]) =>
    `Tap ${item.tapNumber}${item.name ? ` — ${item.name}` : ""}`;
  return {
    documentTitle: `Keg ${fill.kegNumber} · ${summary.beverageName} · Filled Keg`,
    title: `${summary.beverageName} — Keg ${fill.kegNumber}`,
    fill: {
      ...summary,
      fillDate: dateLabel(fill.fillDate),
      updatedAt: fill.updatedAt,
      updatedAtLabel: timestampLabel(
        fill.updatedAt,
        dependencies.displayService.getSettings().timeZone,
      ),
      confirmationLabel: fillDeletionConfirmationLabel(fill),
    },
    pours: pourHistory(dependencies, fill.id, pours),
    ratings: ratingsTable(dependencies.ratingsService.forFill(fill.id)),
    inUse: isEnded
      ? null
      : {
          featured: fill.featured === true,
          mystery: dependencies.tapService.getFillMystery(fill.id).enabled,
          tap:
            tap === undefined
              ? null
              : { label: tapLabel(tap), href: `/admin/taps/${tap.id}/identity#assignment` },
          emptyTaps: taps
            .filter((item) => !item.isRetired && !item.isOccupied)
            .map((item) => ({ id: item.id, label: tapLabel(item), updatedAt: item.updatedAt })),
        },
    deletion: {
      blockers: fillDeletionBlockers(isEnded, "#filled-keg-lifecycle"),
      impact: isEnded ? fillDeletionImpact(dependencies, fill.id) : null,
    },
  };
}

export function registerKegRoomPages(dependencies: RegisterKegRoomPagesDependencies): void {
  // The static path must be registered before /:id for the small path router.
  for (const path of [KEG_ROOM, `${KEG_ROOM}/fills/new`]) {
    registerAdminGet(dependencies, path, (_request, response) =>
      sendAdminShell(dependencies, response),
    );
  }
  registerAdminGet(
    dependencies,
    "/admin/keg-room/fills/:id",
    (_request, response, _context, params) => {
      dependencies.fillService.getFill(params.id ?? "");
      sendAdminShell(dependencies, response);
    },
  );
  registerView(dependencies, "/api/admin/keg-room/views/list", (_params, request) =>
    kegRoomView(dependencies, adminFillPageQueryFromRequest(request)),
  );
  registerView(dependencies, "/api/admin/keg-room/views/new", (_params, request) =>
    newFilledKegView(dependencies, requestUrl(request).searchParams.get("keg")),
  );
  registerView(dependencies, "/api/admin/fills/:id/view", (params, request) =>
    filledKegView(dependencies, params.id!, requestUrl(request).searchParams.get("pours")),
  );

  // Legacy authenticated GET entry points remain redirects only.
  for (const [path, target] of [
    ["/admin/keg-room/fill", `${KEG_ROOM}/fills/new`],
    ["/admin/keg-room/fill/:id", undefined],
    ["/admin/fills", KEG_ROOM],
    ["/admin/fills/:id", undefined],
  ] as const) {
    registerAdminGet(dependencies, path, (_request, response, _context, params) => {
      redirect(response, target ?? filledKegPage(params));
    });
  }
}

export function registerKegRoomMutations(dependencies: RegisterKegRoomMutationsDependencies): void {
  const { fillService, ratingsService, tapService } = dependencies;

  registerFormAction(
    dependencies,
    "/admin/fills/create",
    // A refused form post goes back to the form. The page's own form keeps what was typed.
    `${KEG_ROOM}/fills/new`,
    (form, context) => {
      fillService.createFill(
        {
          beverageId: form.beverageId,
          kegId: form.kegId,
          ...(form.fillDate ? { fillDate: form.fillDate } : {}),
        },
        actor(context),
      );
      return { path: KEG_ROOM, notice: "Filled Keg added." };
    },
  );
  // Pages from before the move buttons still post the whole list after a drag.
  registerAdminAction(
    dependencies,
    "/admin/fills/reorder-on-deck",
    KEG_ROOM,
    (form, context) => {
      const fillIds = (form.fillIds ?? "")
        .split(",")
        .map((value) => value.trim())
        .filter((value) => value.length > 0);
      if (
        fillIds.length === 0 ||
        fillIds.length > 200 ||
        new Set(fillIds).size !== fillIds.length
      ) {
        invalidForm("On Deck order must contain each Filled Keg exactly once.");
      }
      fillService.reorderOnDeck({ fillIds }, actor(context));
    },
    "On Deck order updated.",
  );
  registerFormAction(
    dependencies,
    "/admin/fills/:id/on-deck",
    KEG_ROOM,
    (_form, context, params) => {
      fillService.markOnDeck(params.id!, actor(context));
    },
    { notice: "Filled Keg put On Deck." },
  );
  registerFormAction(
    dependencies,
    "/admin/fills/:id/remove-on-deck",
    KEG_ROOM,
    (_form, context, params) => {
      fillService.removeFromOnDeck(params.id!, actor(context));
    },
    { notice: "Filled Keg taken off On Deck." },
  );
  registerFormAction(dependencies, "/admin/fills/:id/move", KEG_ROOM, (form, context, params) => {
    const ids = fillService.getPublicOnDeck().map((item) => item.fillId);
    const index = ids.indexOf(params.id!);
    const destination = form.direction === "up" ? index - 1 : index + 1;
    if (index < 0) return { path: KEG_ROOM, notice: "This Filled Keg is no longer On Deck." };
    if (destination < 0) return { path: KEG_ROOM, notice: "This Filled Keg is already next." };
    if (destination >= ids.length)
      return { path: KEG_ROOM, notice: "This Filled Keg is already last." };
    [ids[index], ids[destination]] = [ids[destination]!, ids[index]!];
    fillService.reorderOnDeck({ fillIds: ids }, actor(context));
    return { path: KEG_ROOM, notice: "On Deck order updated." };
  });
  registerFollowUpAction(
    dependencies,
    "/admin/fills/:id/kick",
    KEG_ROOM,
    async (form, context, params, record) => {
      if (form.confirmKick !== "true") {
        invalidForm("Confirm that you want to kick this keg.", "confirmKick");
      }
      const reply = { path: KEG_ROOM, notice: "Keg kicked." };
      await fillService.kickFill(
        params.id!,
        { reason: nullable(form.reason) },
        { ...actor(context), inTransaction: () => record(reply) },
      );
      return reply;
    },
  );

  const record = (params: Params) => {
    const fill = fillService.getFill(params.id!);
    return {
      current: {
        featured: fill.featured === true,
        mystery: tapService.getFillMystery(fill.id).enabled,
      },
      revision: fill.updatedAt,
    };
  };
  const checkRevision = (form: Form, params: Params): void => {
    if (form.updatedAt !== fillService.getFill(params.id!).updatedAt)
      throw new ApplicationError({
        category: "conflict",
        code: "fill.stale_revision",
        clientMessage: "This Filled Keg changed on another device. Check it, then try again.",
      });
  };
  const registerSetting = (
    name: "featured" | "mystery",
    title: string,
    save: (id: string, value: boolean, context: AdminContext) => void,
  ): void => {
    const run = (form: Form, context: AdminContext, params: Params): void => {
      const value = form[name];
      if (value !== "true" && value !== "false")
        invalidForm(`Choose On or Off for the ${title} setting.`, name);
      save(params.id!, value === "true", context);
    };
    const handle: AdminAutosaveSpec["handle"] = (body, context, params) => {
      run(body as Form, context, params);
      return {
        resource: { [name]: body[name] === "true" },
        revision: fillService.getFill(params.id!).updatedAt,
      };
    };
    registerFormAction(dependencies, `/admin/fills/:id/${name}`, filledKegPage, run, {
      notice: `${title} setting updated.`,
      validate: checkRevision,
      autosave: { handle, current: record, validationFields: validationFieldsFor([name]) },
    });
  };
  registerSetting("featured", "Featured", (id, featured, context) => {
    fillService.setFeatured(id, { featured }, actor(context));
  });
  registerSetting("mystery", "Mystery", (id, mystery, context) => {
    tapService.setFillMystery(id, { mystery }, actor(context));
  });

  registerFormAction(
    dependencies,
    "/admin/fills/:id/ratings/clear",
    filledKegPage,
    (_form, context, params) => {
      ratingsService.clear(fillService.getFill(params.id!).id, actor(context));
    },
    { notice: "Ratings cleared.", apiPath: "/api/admin/fills/:id/actions/clear-ratings" },
  );
  registerFormAction(
    dependencies,
    "/admin/fills/:id/delete",
    // A refused deletion stays on the Filled Keg's page.
    filledKegPage,
    (form, context, params) => {
      if (form.confirmation === undefined || form.confirmation.trim() === "") {
        invalidForm(
          "Type the exact visible Filled Keg label to confirm permanent deletion.",
          "confirmation",
        );
      }
      fillService.deleteFill(
        params.id!,
        { reason: nullable(form.reason), confirmation: form.confirmation },
        actor(context),
      );
      return { path: KEG_ROOM, notice: "Filled Keg deleted." };
    },
  );
}

/** What else deleting an ended Fill removes; a failed lookup leaves the sentence out. */
function fillDeletionImpact(
  dependencies: RegisterKegRoomPagesDependencies,
  fillId: string,
): string | null {
  try {
    const impact = dependencies.fillService.getDeletionImpact(fillId);
    const sentence = deletionImpactSentence(impact.impacts, "fills");
    const partyCount = impact.tastingPartyCount ?? 0;
    const parties = partyCount
      ? `${partyCount} tasting ${partyCount === 1 ? "party" : "parties"}`
      : null;
    if (impact.beverageAutoDeleted) {
      return [
        sentence,
        "Deleting the last Filled Keg also deletes its beverage and all its tastings.",
        parties ? `This also deletes ${parties} and their answers. Their links stop working.` : "",
      ]
        .filter(Boolean)
        .join(" ");
    }
    return parties
      ? `${sentence} Parties for this keg keep their closed links and answers with the beverage (${parties}).`
      : sentence;
  } catch (error) {
    reportFailure(error, {
      operation: "admin.fill.deletion_impact",
      ...(dependencies.logger ? { logger: dependencies.logger } : {}),
    });
    return null;
  }
}

/** What is left in a Filled Keg, in words. */
function remainingLabel(fill: AdminFillView, card: PublicTapCardView | undefined): string {
  if (card?.waitingForMeasurement === true) return "Waiting for measurement";
  const servings = card?.servingsRemaining;
  if (typeof servings === "number" && Number.isFinite(servings) && servings >= 0)
    return `${Math.floor(servings)} servings estimated`;
  if (card?.estimate) return card.estimate;
  const percent = roundedPercent(card);
  if (percent !== null) return `${percent}% remaining`;
  if (fill.state === "on_tap") return "Estimate unavailable";
  return fill.state === "ended" ? "Ended" : "Not on tap";
}

function roundedPercent(card: PublicTapCardView | undefined): number | null {
  const percent = card?.fillPercent;
  if (typeof percent !== "number" || !Number.isFinite(percent)) return null;
  return Math.round(Math.min(100, Math.max(0, percent)) * 10) / 10;
}

export function filledKegSummary(
  fill: AdminFillView,
  publicCards: readonly PublicTapCardView[],
): FilledKegSummary {
  // Match only by the non-Mystery public fillId. Public projections may hide
  // identity for Mystery Taps; their runtime metrics must not cross that
  // visibility boundary into this privileged Admin card.
  const card = publicCards.find((candidate) => candidate.fillId === fill.id);
  const beverageName = boundedAdminString(fill.beverageName, 160) ?? "Unknown beverage";
  const tapNumber = fill.tapNumber ?? card?.tapNumber;
  return {
    id: fill.id,
    beverageName,
    keg: {
      id: fill.kegId,
      label: kegLabel(fill.kegNumber, boundedAdminString(fill.kegLabel, 120)),
    },
    state: fill.state,
    badge: { label: fillStateLabel(fill.state), tone: fill.state },
    tap: tapNumber ? { id: fill.tapId ?? card?.id ?? null, label: `Tap ${tapNumber}` } : null,
    queueLabel:
      fill.onDeckOrder === null || fill.onDeckOrder === undefined
        ? null
        : fill.onDeckOrder === 1
          ? "Next"
          : `Number ${fill.onDeckOrder} in line`,
    remaining: remainingLabel(fill, card),
    vessel: {
      graphic: getVesselDescriptor(safeVesselForDisplay(fill.fillGlass) ?? "pint_glass"),
      displayColor: beverageDisplayColor({
        displayColor: fill.displayColor,
        srm: fill.srm,
        beverageType: fill.beverageType,
      }),
      accessibleLabel: `${beverageName} Filled Keg`,
      fillPercent:
        roundedPercent(card) ?? (fill.state === "available" || fill.state === "on_deck" ? 100 : 0),
    },
  };
}
