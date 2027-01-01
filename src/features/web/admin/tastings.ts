import { randomUUID } from "node:crypto";
import type { IncomingMessage } from "node:http";
import { redirect } from "../../../infrastructure/http/html.ts";
import { ApplicationError } from "../../../shared/errors.ts";
import { hasFlavorProfileContent } from "../../../shared/story/profile.ts";
import { TASTING_AXES } from "../../../shared/story/flavor/recipe-flavor.ts";
import { axes, common, opening, otherAxes } from "../../../shared/tasting/answers.ts";
import {
  matchStyle,
  styleBar,
  styleByCode,
  styleNumber,
  styleRangeLine,
} from "../../../shared/tasting/styles.ts";
import { requireUuid, validationError } from "../../../shared/validation.ts";
import type {
  MovedView,
  SavedTastingView,
  TasteFormView,
  TasteView,
} from "../../../shared/web/admin-beverages.ts";
import { vocabulary } from "../../story/flavor/server-catalog.ts";
import type { WebRouteDependencies } from "../contracts.ts";
import { styleChoice } from "./beverage-detail.ts";
import { checkBeverageRevision } from "./beverages.ts";
import { messageLocation, requestUrl } from "./context.ts";
import { flavorReason, wordReasons } from "./flavor-reasons.ts";
import { registerAdminGet } from "./http.ts";
import { timestampLabel } from "./presentation.ts";
import { sendAdminShell } from "./shell.ts";
import { unitSystemOf } from "./units.ts";
import { registerFormAction, registerView } from "./views.ts";

const root = "/admin/beverages/:id";
const base = (id: string) => "/admin/beverages/" + encodeURIComponent(id);
const tapSuffix = (tap: number) => (tap ? "?tap=" + tap : "");
function tapNumber(value: string) {
  if (value && !/^[1-9]\d{0,8}$/.test(value)) throw validationError("tap", "Invalid Tap number");
  return Number(value);
}
function switchValue(query: URLSearchParams, name: string) {
  const value = query.get(name);
  if (value === null) return undefined;
  if (value === "0" || value === "1") return value === "1";
  throw validationError(name, "Invalid tasting mode.");
}
function missing(): never {
  throw new ApplicationError({
    category: "not_found",
    code: "tasting.not_found",
    clientMessage: "Tasting not found.",
  });
}

export function registerTastings(d: WebRouteDependencies) {
  const service = d.tastingService;
  function assignedTaps(id: string) {
    return d.tapService
      .listTaps()
      .filter((t) => !t.isRetired && t.activeAssignment?.beverageId === id);
  }
  /** A structured tasting has its own pages, which start from the Filled Keg on the Tap. */
  function structuredStart(id: string, query: URLSearchParams): string | null {
    if (query.get("structured") !== "1") return null;
    query.delete("structured");
    const beverage = requireUuid(id, "beverage");
    const tap = tapNumber(query.get("tap") ?? "");
    const fill = assignedTaps(beverage).find((item) => item.tapNumber === tap)?.activeAssignment
      ?.fillId;
    const setup = new URLSearchParams({ beverage });
    if (fill) setup.set("fill", fill);
    return "/admin/tastings/solo/start?" + setup.toString();
  }

  function tasteView(id: string, request: IncomingMessage): TasteView | MovedView {
    const path = base(id);
    const query = requestUrl(request).searchParams;
    const structured = structuredStart(id, query);
    if (structured !== null) return { moved: structured };
    const editing = query.get("tasting");
    const tap = tapNumber(query.get("tap") ?? "");
    const detail = d.beverageService.getBeverage(id);
    const presentation = detail.effectivePresentation;
    const beer = presentation.beverageType === "beer";
    const latest = service.latest(id);
    if (editing !== null && latest?.id !== editing)
      return {
        moved: messageLocation(
          path + "/flavor",
          "error",
          "Only the latest tasting can be changed.",
        ),
      };
    const previous = editing === null ? undefined : latest;
    const defaults = service.guidanceDefaults();
    const start = switchValue(query, "start") === true;
    const isPublic = previous?.isPublic ?? switchValue(query, "public") ?? true;
    const recipeSwitch = switchValue(query, "recipe") ?? (start ? false : defaults.showRecipe);
    const styleSwitch = switchValue(query, "style") ?? (start ? false : defaults.showStyle);
    const showRecipe = beer && (previous !== undefined || recipeSwitch);
    const matched = beer
      ? (styleByCode(service.styleOverride(id)) ?? matchStyle(presentation.style))
      : undefined;
    const showStyle = styleSwitch && matched !== undefined;
    const page = {
      path,
      name: presentation.name,
      beer,
      tap,
      parent: tap
        ? { label: "Tap " + tap, href: "/t/" + tap }
        : { label: presentation.name, href: path + "/flavor" },
      isPublic,
      showRecipe,
      showStyle,
      styleHref: path + (detail.beverage.ownershipType === "custom" ? "" : "/presentation"),
      styleName: presentation.style,
    };
    if (previous === undefined && !start)
      return {
        ...page,
        step: "setup",
        updatedAt: detail.beverage.updatedAt,
        matched: matched ? { code: matched.code, name: matched.name } : null,
        styleChoice: styleChoice(d, detail),
      };

    const { flavor: r } = d.storyService.getRecipeFlavor(detail);
    const prefill = previous ?? (isPublic ? service.latestPublic(id) : latest);
    const hidden = beer && !showRecipe;
    const o = opening(r, beer, hidden, previous !== undefined, prefill, detail.sensoryOverrides);
    const taps = assignedTaps(id);
    const fillId = (
      taps.find((t) => t.tapNumber === tap) ?? (taps.length === 1 ? taps[0] : undefined)
    )?.activeAssignment?.fillId;
    const display = d.displayService.getSettings();
    const picks = o.selectedWords ?? [];
    const ranked = r.words.map((w) => w.word);
    // The tasting's own form can turn the style on later, so it always gets the matched one.
    const style = previous !== undefined || showStyle ? matched : undefined;
    const bars = (beer ? axes : otherAxes).map((key): TasteFormView["bars"][number] => {
      const { label, stops } = TASTING_AXES[key];
      const range = style && styleBar(style, key);
      return {
        key,
        label,
        stops,
        shown: (showRecipe ? o.shown[key] : undefined) ?? null,
        selected: o.selected[key] ?? null,
        skipped: previous !== undefined && !previous.axes[key],
        reason: showRecipe ? flavorReason(key, r.axes[key], unitSystemOf(display)) : null,
        style: range
          ? {
              first: range[0],
              last: range[1],
              sentence: range[2],
              label:
                range[0] === range[1]
                  ? stops[range[0]]
                  : stops[range[0]] + " to " + stops[range[1]],
            }
          : null,
      };
    });
    const fields: Record<string, string> = {
      id: editing ?? randomUUID(),
      fill: (previous ? previous.fillId : fillId) ?? "",
      tap: tap ? String(tap) : "",
      hidden: o.hidden ? "1" : "0",
      public: isPublic ? "1" : "0",
      initial: o.selectedWords === null ? "" : o.selectedWords.join(",") || "none",
      top: o.top.join(","),
    };
    if (previous) fields.revision = previous.updatedAt;
    else if (!o.hidden) {
      fields.prefillId = prefill?.id ?? "";
      fields.prefillRevision = prefill?.updatedAt ?? "";
    }
    for (const { key, shown, selected } of bars) {
      if (shown !== null) fields["shown_" + key] = String(shown);
      if (selected !== null) fields["initial_" + key] = String(selected);
    }
    return {
      ...page,
      // A blind form names no style, not even in what the page only reads.
      styleName: o.hidden && !style ? null : presentation.style,
      step: "form",
      editing,
      restartHref:
        path +
        "/taste?" +
        new URLSearchParams({
          ...(tap ? { tap: String(tap) } : {}),
          recipe: showRecipe ? "1" : "0",
          style: showStyle ? "1" : "0",
          public: isPublic ? "1" : "0",
        }).toString(),
      hidden: o.hidden,
      facts: {
        abv:
          (style || showRecipe || !beer) && presentation.abv !== null
            ? styleNumber(presentation.abv)
            : null,
        ibu: showRecipe && presentation.ibu !== null ? styleNumber(presentation.ibu) : null,
      },
      style: style
        ? {
            code: style.code,
            name: style.name,
            source: style.source,
            summary: styleRangeLine(style, presentation, showRecipe),
            words: showRecipe ? style.words : [],
          }
        : null,
      previous:
        previous === undefined && prefill
          ? timestampLabel(prefill.tastedAt, display.timeZone)
          : null,
      fields,
      bars,
      fold: service.count() >= 3,
      suggestions: o.hidden ? common : ranked,
      moreSuggestions: o.hidden ? [] : [...new Set([...r.unknownDoseWords, ...picks])],
      vocabulary,
      picks,
      none: o.selectedWords?.length === 0,
      tinted: showRecipe ? ranked.slice(0, 5) : [],
      top: o.top,
      reasons: showRecipe ? wordReasons(r.words) : [],
      showGreen: beer && (o.hidden || (o.shown.hopAroma ?? 0) >= 3 || !!previous?.stillGreen),
      green: !!previous?.stillGreen,
      note: previous?.note ?? null,
    };
  }

  registerAdminGet(d, root + "/sensory", (_req, res, _ctx, p) =>
    redirect(res, base(p.id!) + "/flavor"),
  );
  registerAdminGet(d, root + "/taste", (request, response, _context, params) => {
    d.beverageService.getBeverage(params.id!);
    const structured = structuredStart(params.id!, requestUrl(request).searchParams);
    if (structured !== null) redirect(response, structured);
    else sendAdminShell(d, response);
  });
  registerView(d, `/api${root}/view/taste`, (params, request) => tasteView(params.id!, request));
  registerFormAction(
    d,
    root + "/tasting-style",
    (params, form) => {
      const path = base(params.id!);
      if (form.returnTo === "taste") {
        const query = new URLSearchParams();
        if (form.tap && /^[1-9]\d{0,8}$/.test(form.tap)) query.set("tap", form.tap);
        if (form.showRecipe === "0" || form.showRecipe === "1")
          query.set("recipe", form.showRecipe);
        if (form.showStyle === "0" || form.showStyle === "1") query.set("style", form.showStyle);
        if (form.public === "0" || form.public === "1") query.set("public", form.public);
        return path + "/taste" + (query.size ? "?" + query.toString() : "");
      }
      return path + (form.returnTo === "presentation" ? "/presentation" : "");
    },
    (form, _context, params) => {
      const id = requireUuid(params.id, "id");
      const detail = checkBeverageRevision(d.beverageService, id, form);
      if (detail.effectivePresentation.beverageType !== "beer")
        throw validationError("style", "BJCP tasting styles are available for beer.");
      if (form.style !== "" && !styleByCode(form.style ?? null))
        throw validationError("style", "Choose a BJCP style from the list.");
      service.setStyleOverride(id, form.style || null);
    },
    {
      notice: "BJCP tasting style saved.",
      record: (params) => ({
        current: { style: service.styleOverride(params.id!) ?? "" },
        revision: d.beverageService.getBeverage(params.id!).beverage.updatedAt,
      }),
    },
  );

  function savedView(
    id: string,
    tastingId: string,
    request: IncomingMessage,
  ): SavedTastingView | MovedView {
    const path = base(id);
    const tap = tapNumber(requestUrl(request).searchParams.get("tap") ?? "");
    const detail = d.beverageService.getBeverage(id);
    const latest = service.latest(id);
    if (!latest || latest.id !== tastingId) {
      if (!service.history(id).some((t) => t.id === tastingId)) missing();
      return {
        moved: messageLocation(path + "/flavor", "notice", "A newer tasting is shown now."),
      };
    }
    const taps = assignedTaps(id).filter((t) => t.enabled);
    const previewTap =
      taps.find((t) => t.tapNumber === tap) ?? (taps.length === 1 ? taps[0] : undefined);
    const story =
      latest.isPublic && previewTap ? d.storyService.getStory(previewTap.id) : undefined;
    const publicProfile = story?.flavorProfile;
    const publicPreview = hasFlavorProfileContent(publicProfile);
    const profile = publicPreview
      ? publicProfile
      : (latest.isPublic
          ? d.storyService.getBeverageGuidance(id)
          : d.storyService.getAdminBeverageGuidance(id)
        ).flavorProfile;
    const showFlavorProfile = hasFlavorProfileContent(profile);
    const visible = previewTap
      ? Number(publicPreview)
      : taps.filter((t) => hasFlavorProfileContent(d.storyService.getStory(t.id)?.flavorProfile))
          .length;
    let notice: string | null = null;
    if (!latest.isPublic) notice = "Saved to Admin as a private tasting.";
    else if (showFlavorProfile) {
      if (!taps.length) notice = "Guests will see it once this is on tap.";
      else if (story && publicProfile === null)
        notice = "Guests can't see this while it's a mystery.";
      else if (previewTap && !publicPreview)
        notice = "Guests see no flavor profile on this Tap’s Story.";
      else if (!visible) notice = "Guests see no flavor profile on the current Stories.";
      else if (previewTap || visible === taps.length) notice = "Guests see it on the Story now.";
      else
        notice = "Guests see it on some Taps. Visibility depends on each Tap’s Mystery settings.";
    }
    return {
      name: detail.effectivePresentation.name,
      parent: tap
        ? { label: "Tap " + tap, href: "/t/" + tap }
        : { label: "Flavor", href: path + "/flavor" },
      notice,
      previewTitle: publicPreview
        ? "What guests see on Tap " + previewTap!.tapNumber
        : "Full flavor profile",
      profile: showFlavorProfile ? (profile ?? null) : null,
      summary:
        publicPreview && !story?.presentation.description ? (story?.flavor?.summary ?? null) : null,
      editHref: path + "/taste?tasting=" + latest.id + (tap ? "&tap=" + tap : ""),
    };
  }
  registerAdminGet(d, root + "/tastings/:tastingId", (_request, response, _context, params) => {
    if (!service.history(params.id!).some((t) => t.id === params.tastingId)) missing();
    sendAdminShell(d, response);
  });
  registerView(d, `/api${root}/view/tastings/:tastingId`, (params, request) =>
    savedView(params.id!, params.tastingId!, request),
  );

  const limits = { form: { maxFields: 256, maxBytes: 24_576 }, maxBytes: 24_576 };
  const flavorPath = (params: Readonly<Record<string, string>>) => base(params.id!) + "/flavor";
  for (const suffix of ["", "/:tastingId"]) {
    registerFormAction(
      d,
      root + "/tastings" + suffix,
      flavorPath,
      (form, _context, params) => {
        const id = requireUuid(params.id, "id");
        const detail = d.beverageService.getBeverage(id);
        if (form.style && !styleByCode(form.style))
          throw validationError(
            "style",
            "That BJCP style is unavailable. Start the tasting again.",
          );
        const result = service.save(
          id,
          form,
          detail.effectivePresentation.beverageType === "beer",
          params.tastingId,
          () => d.storyService.getRecipeFlavor(detail).flavor.axes,
        );
        if (result.error) {
          const { field, message } = result.error;
          throw new ApplicationError({
            category: "validation",
            code: "tasting.invalid",
            clientMessage: message,
            details: { field },
          });
        }
        return {
          path: base(id) + "/tastings/" + result.id + tapSuffix(tapNumber(form.tap ?? "")),
          notice: "Tasting saved.",
        };
      },
      {
        ...limits,
        apiPath: `/api${root}${suffix && "/tastings" + suffix}/actions/${suffix ? "save" : "tastings"}`,
      },
    );
  }
  registerFormAction(
    d,
    root + "/tastings/:tastingId/delete",
    flavorPath,
    (form, _context, params) => ({
      notice: service.delete(requireUuid(params.id, "id"), params.tastingId!, form.revision)
        ? "Tasting deleted."
        : "This tasting has already been deleted.",
    }),
    {
      record: (params) => {
        const tasting = service.history(params.id!).find(({ id }) => id === params.tastingId);
        if (!tasting) missing();
        const { updatedAt } = tasting;
        return { current: { updatedAt }, revision: updatedAt };
      },
    },
  );
}
