import { redirect } from "../../../infrastructure/http/html.ts";
import type { AdminFillView } from "../../fills/types.ts";
import { swapKeg } from "../../fills/swap.ts";
import { KEG_CLEANED } from "../../maintenance/service.ts";
import type { AdminTapView } from "../../taps/types.ts";
import type { RegisterTagPagesDependencies } from "../contracts.ts";
import { actor, requestUrl } from "./context.ts";
import { invalidForm } from "./forms.ts";
import { registerAdminAction, registerAdminGet } from "./http.ts";
import { renderAdmin } from "./layout.ts";
import { kegTag, tapTag } from "./tag-address.ts";
import { tapPagePath } from "./tap-detail.ts";
import { measurementText, unitSystemOf } from "./units.ts";
import { timestampLabel } from "./presentation.ts";

/** At this level a Tap's tag offers the swap first. */
const LOW_PERCENT = 10;

const swapPath = (tapId: string): string => `/admin/taps/${encodeURIComponent(tapId)}/swap`;
const tagNumber = (value: string | undefined): number | null =>
  /^[1-9]\d{0,8}$/u.test(value ?? "") ? Number(value) : null;

const tapLabel = (tap: Pick<AdminTapView, "tapNumber" | "name">): string =>
  `Tap ${tap.tapNumber}${tap.name ? ` — ${tap.name}` : ""}`;
const fillLabel = (fill: AdminFillView): string => `${fill.beverageName} (Keg ${fill.kegNumber})`;

/** A big button on a tag's page: a link, or a form that does it at once. */
interface TagAction {
  readonly label: string;
  readonly detail?: string;
  readonly href?: string;
  readonly post?: string;
  readonly fields?: readonly { readonly name: string; readonly value: string }[];
}

export function registerTagPages(dependencies: RegisterTagPagesDependencies): void {
  registerTapTag(dependencies);
  registerKegTag(dependencies);
  registerSwap(dependencies);
}

function registerTapTag(dependencies: RegisterTagPagesDependencies): void {
  const { displayService, fillService, healthService, storyService, tapService } = dependencies;
  const tapOf = (value: string | undefined): AdminTapView | undefined => {
    const number = tagNumber(value);
    return tapService.listTaps().find((tap) => tap.tapNumber === number && !tap.isRetired);
  };

  registerAdminGet(
    dependencies,
    "/t/:number",
    (request, response, context, params) => {
      const tap = tapOf(params.number);
      if (tap === undefined) {
        renderAdmin(
          dependencies,
          response,
          request,
          context,
          "/admin/tag",
          "No such Tap",
          "/admin/taps",
          {
            header: {
              title: "No such Tap",
              intro: "This tag is for a Tap that doesn't exist, or was retired.",
            },
            facts: [],
            actions: [{ label: "All Taps", href: "/admin/taps" }] satisfies TagAction[],
            more: [],
          },
        );
        return;
      }
      const { timeZone } = displayService.getSettings();
      const state = storyService.getRevealedTapState(tap.id);
      const fillId = tap.activeAssignment?.fillId;
      const fill = fillId === undefined ? undefined : fillService.getFill(fillId);
      const cleaning = healthService.getLineCleaning(tap.id);
      const lineDue = cleaning.dueAt !== null && Date.parse(cleaning.dueAt) <= Date.now();
      const percent = fill === undefined ? null : (state?.fillPercent ?? null);

      const clean = (lines: "this" | "all", label: string): TagAction => ({
        label,
        post: `/admin/taps/${tap.id}/line-cleaned`,
        fields: [{ name: "lines", value: lines }],
      });
      const swap: TagAction =
        fill === undefined
          ? { label: "Put a keg on", href: swapPath(tap.id) }
          : {
              label: "Swap the keg",
              detail: "Kick this one and put the next one on.",
              href: swapPath(tap.id),
            };
      const cleaned = clean("this", "This line cleaned");
      const a = tap.activeAssignment;
      const tasted = a && dependencies.tastingService.status(a).tasted;
      const taste: TagAction[] = a
        ? [
            {
              href: "/admin/beverages/" + a.beverageId + "/taste?tap=" + tap.tapNumber,
              label: tasted
                ? "Taste it again"
                : a.beverageType === "beer"
                  ? "Taste this beer"
                  : "Taste this",
              ...(!tasted ? { detail: "Not tasted yet" } : {}),
            },
          ]
        : [];
      const due =
        tap.levelPausedAt !== null || lineDue || (percent !== null && percent <= LOW_PERCENT);
      const swapFirst = fill === undefined || (percent !== null && percent <= LOW_PERCENT);
      renderAdmin(
        dependencies,
        response,
        request,
        context,
        "/admin/tag",
        tapLabel(tap),
        "/admin/taps",
        {
          documentTitle: `Tap ${tap.tapNumber} · Phone tag`,
          header: { title: tapLabel(tap) },
          facts: [
            {
              label: "Pouring",
              value: fill === undefined ? "Nothing" : fillLabel(fill),
              href: fill === undefined ? null : `/admin/keg-room/fills/${fill.id}`,
            },
            ...(percent === null
              ? []
              : [{ label: "Left", value: `${Math.round(percent)}%`, href: null }]),
            {
              label: "Line cleaned",
              value:
                cleaning.cleanedAt === null
                  ? "Never logged"
                  : `${timestampLabel(cleaning.cleanedAt, timeZone)}${lineDue ? " · due now" : ""}`,
              href: tapPagePath(tap.id, "maintenance"),
            },
          ],
          actions: [
            ...(!due && !tasted ? taste : []),
            ...(tap.levelPausedAt === null
              ? []
              : [
                  {
                    label: "Finish the scale check",
                    detail: "The level is paused until you do.",
                    href: `/admin/taps/${tap.id}/scale`,
                  },
                ]),
            ...(swapFirst && !lineDue ? [swap, cleaned] : [cleaned, swap]),
            ...(due && !tasted ? taste : []),
          ] satisfies TagAction[],
          more: [
            ...(tasted ? taste : []),
            clean("all", "All lines cleaned"),
            { label: "Check the scale", href: `/admin/taps/${tap.id}/scale` },
            { label: "All settings", href: tapPagePath(tap.id, "card") },
          ] satisfies TagAction[],
        },
      );
    },
    // A guest sees what the Tap pours, or the dashboard, which says nothing about why.
    (_request, response, params) => {
      const tap = tapOf(params.number);
      redirect(
        response,
        tap === undefined || storyService.getStory(tap.id) === undefined
          ? "/"
          : `/taps/${encodeURIComponent(tap.id)}/story?tag=1`,
        302,
      );
    },
  );

  registerAdminAction(
    dependencies,
    "/admin/taps/:id/line-cleaned",
    (params) => {
      const tap = tapService.listTaps().find((item) => item.id === params.id);
      return tap === undefined ? "/admin/taps" : tapTag(tap.tapNumber);
    },
    (form, context, params) => {
      if (form.lines !== "all" && form.lines !== "this") invalidForm("Choose what was cleaned.");
      const all = form.lines === "all";
      const { logged } = dependencies.maintenanceService.logLines(
        all ? "all" : params.id!,
        "line_cleaned",
        { skipRepeats: true },
        actor(context),
      );
      return {
        notice:
          logged.length === 0
            ? "Already logged a moment ago."
            : all
              ? "All lines logged as cleaned."
              : "Line logged as cleaned.",
      };
    },
  );
}

function registerKegTag(dependencies: RegisterTagPagesDependencies): void {
  const { displayService, fillService, kegService, maintenanceService, tapService } = dependencies;

  registerAdminGet(dependencies, "/k/:number", (request, response, context, params) => {
    const number = tagNumber(params.number);
    const keg = kegService.listKegs().find((item) => item.kegNumber === number);
    if (keg === undefined) {
      const title = number === null ? "No such Keg" : `Keg ${number}`;
      renderAdmin(
        dependencies,
        response,
        request,
        context,
        "/admin/tag",
        title,
        "/admin/keg-room/kegs",
        {
          header: { title, intro: "Tapboard doesn't know this keg yet." },
          facts: [],
          actions: [
            number === null
              ? { label: "All Kegs", href: "/admin/keg-room/kegs" }
              : { label: `Add Keg ${number}`, href: `/admin/keg-room/kegs/new?number=${number}` },
          ] satisfies TagAction[],
          more: [],
        },
      );
      return;
    }
    const settings = displayService.getSettings();
    const fill = fillService.listFills({ kegId: keg.id }).find((item) => item.state !== "ended");
    const uncleaned = maintenanceService.uncleanedKegs().get(keg.id);
    const kegPage = `/admin/keg-room/kegs/${keg.id}`;
    const cleaned: TagAction = { label: "Keg cleaned", post: `/admin/kegs/${keg.id}/cleaned` };
    const weigh: TagAction = { label: "Weigh it empty", href: `${kegPage}/weigh` };
    const refill: TagAction = {
      label: "Fill it",
      href: `/admin/keg-room/fills/new?keg=${keg.id}`,
    };
    const onTap = tapService
      .listTaps()
      .find((tap) => fill !== undefined && tap.activeAssignment?.fillId === fill.id);
    const actions: TagAction[] =
      fill === undefined
        ? keg.isActive
          ? uncleaned === undefined
            ? [refill, weigh, cleaned]
            : [cleaned, weigh, refill]
          : [cleaned, weigh]
        : onTap === undefined
          ? tapService
              .listTaps()
              .filter((tap) => !tap.isRetired)
              .sort(
                (left, right) =>
                  Number(left.isOccupied) - Number(right.isOccupied) ||
                  left.tapNumber - right.tapNumber,
              )
              .map((tap) => ({
                label: `Put it on ${tapLabel(tap)}`,
                detail: tap.isOccupied ? "Kicks the keg that is on it now." : "This Tap is free.",
                href: `${swapPath(tap.id)}?next=${fill.id}`,
              }))
          : [
              { label: "Swap the keg", href: swapPath(onTap.id) },
              { label: `Open ${tapLabel(onTap)}`, href: tapTag(onTap.tapNumber) },
            ];
    renderAdmin(
      dependencies,
      response,
      request,
      context,
      "/admin/tag",
      `Keg ${keg.kegNumber}`,
      "/admin/keg-room/kegs",
      {
        documentTitle: `Keg ${keg.kegNumber} · Phone tag`,
        header: { title: `Keg ${keg.kegNumber}${keg.label ? ` — ${keg.label}` : ""}` },
        facts: [
          {
            label: "Holds",
            value:
              fill === undefined
                ? "Empty"
                : `${fill.beverageName}${onTap === undefined ? "" : `, on ${tapLabel(onTap)}`}`,
            href: fill === undefined ? null : `/admin/keg-room/fills/${fill.id}`,
          },
          ...(uncleaned === undefined
            ? []
            : [{ label: "Not cleaned since", value: uncleaned.beverageName, href: null }]),
          {
            label: "Empty weight",
            value:
              keg.currentTareG === 0
                ? "Not known yet"
                : measurementText("weight", keg.currentTareG, unitSystemOf(settings)),
            href: null,
          },
        ],
        actions,
        more: [{ label: "All details", href: kegPage }] satisfies TagAction[],
      },
    );
  });

  registerAdminAction(
    dependencies,
    "/admin/kegs/:id/cleaned",
    (params) => {
      const keg = kegService.listKegs().find((item) => item.id === params.id);
      return keg === undefined ? "/admin/keg-room/kegs" : kegTag(keg.kegNumber);
    },
    (_form, context, params) => ({
      notice: maintenanceService.logKeg(
        params.id!,
        KEG_CLEANED,
        { skipRepeats: true },
        actor(context),
      )
        ? "Keg logged as cleaned."
        : "Already logged a moment ago.",
    }),
  );
}

/** Kicks one keg and puts the next one on, with the line cleaning in between, in one step. */
function registerSwap(dependencies: RegisterTagPagesDependencies): void {
  const { fillService, kegService, storyService, tapService } = dependencies;

  registerAdminGet(dependencies, "/admin/taps/:id/swap", (request, response, context, params) => {
    const tap = tapService.getTap(params.id ?? "");
    const fillId = tap.activeAssignment?.fillId ?? null;
    const current = fillId === null ? null : fillService.getFill(fillId);
    const waiting = fillService
      .listFills()
      .filter((fill) => fill.state === "on_deck" || fill.state === "available")
      .sort(
        (left, right) =>
          (left.onDeckOrder ?? Infinity) - (right.onDeckOrder ?? Infinity) ||
          left.kegNumber - right.kegNumber,
      );
    const percent =
      current === null ? null : (storyService.getRevealedTapState(tap.id)?.fillPercent ?? null);
    // Tapboard can be wrong about a nearly empty keg, so only a clear rest is worth a warning.
    const left =
      percent !== null && Math.round(percent) > LOW_PERCENT ? `${Math.round(percent)}%` : null;
    const asked = requestUrl(request).searchParams.get("next");
    const chosen =
      waiting.find((fill) => fill.id === asked) ?? waiting.find((fill) => fill.state === "on_deck");
    renderAdmin(
      dependencies,
      response,
      request,
      context,
      "/admin/tap-swap",
      current === null ? "Put a keg on" : "Swap the keg",
      "/admin/taps",
      {
        documentTitle: `${current === null ? "Put a keg on" : "Swap the keg"} · Tap ${tap.tapNumber}`,
        breadcrumbParents: [{ label: tapLabel(tap), href: tapPagePath(tap.id, "card") }],
        tap: {
          label: tapLabel(tap),
          retired: tap.isRetired,
          action: swapPath(tap.id),
          back: tapTag(tap.tapNumber),
        },
        current:
          current === null
            ? null
            : {
                id: current.id,
                label: fillLabel(current),
                left,
                takeOffHref: tapPagePath(tap.id, "identity"),
                weighHref: `/admin/keg-room/kegs/${kegService.getKeg(current.kegId).keg.id}/weigh`,
              },
        waiting: waiting.map((fill) => ({
          id: fill.id,
          label: fillLabel(fill),
          onDeck: fill.state === "on_deck",
          chosen: fill.id === chosen?.id,
        })),
      },
    );
  });

  registerAdminAction(
    dependencies,
    "/admin/taps/:id/swap",
    (params) => swapPath(params.id ?? ""),
    async (form, context, params) => {
      const expectedFillId = form.current ? form.current : null;
      const nextFillId = form.next === "none" ? null : (form.next ?? "");
      if (nextFillId === "" || (nextFillId === null && expectedFillId === null))
        invalidForm("Choose the keg that goes on.");
      if (expectedFillId !== null && form.confirmKick !== "true")
        invalidForm("Confirm that you want to kick this keg.");
      await swapKeg(
        dependencies,
        params.id!,
        {
          expectedFillId,
          nextFillId,
          lineCleaned: form.lineCleaned === "true",
          mystery: form.mystery === "true",
        },
        { sessionId: context.session.id },
      );
      return {
        path: tapTag(tapService.getTap(params.id!).tapNumber),
        notice:
          nextFillId === null
            ? "Keg kicked. The Tap is empty."
            : `${fillLabel(fillService.getFill(nextFillId))} is on the Tap.`,
      };
    },
  );
}
