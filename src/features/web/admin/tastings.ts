import { vocabulary } from "../../story/flavor/server-catalog.ts";
import { hasFlavorProfileContent } from "../../../shared/story/profile.ts";
import { randomUUID } from "node:crypto";
import { renderAdminNotFound } from "./not-found.ts";
import { redirect } from "../../../infrastructure/http/html.ts";
import { ApplicationError, isApplicationError } from "../../../shared/errors.ts";
import { requireUuid, validationError } from "../../../shared/validation.ts";
import { axes, common, opening, otherAxes } from "../../../shared/tasting/answers.ts";
import {
  BEER_STYLES,
  matchStyle,
  styleBar,
  styleByCode,
  styleNumber,
  styleRangeLine,
} from "../../../shared/tasting/styles.ts";
import {
  parseForm,
  type Form,
  type TastingError,
} from "../../../shared/tasting/tasting-validation.ts";
import { TASTING_AXES } from "../../../shared/story/flavor/recipe-flavor.ts";
import type { WebRouteDependencies } from "../contracts.ts";
import {
  registerAdminAction,
  registerAdminGet,
  registerAdminFormPage,
  type AdminPageRequest,
} from "./http.ts";
import { messageLocation, requestUrl } from "./context.ts";
import { renderAdmin } from "./layout.ts";
import { flavorReason, wordReasons } from "./flavor-reasons.ts";
import { unitSystemOf } from "./units.ts";
import { timestampLabel } from "./presentation.ts";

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
  function showConflict(
    { request, response, context, params }: AdminPageRequest,
    form: Form,
    message: string,
  ) {
    const id = params.id!;
    const path = base(id);
    const beverage = d.beverageService.getBeverage(id).effectivePresentation;
    const beer = beverage.beverageType === "beer";
    const draft = parseForm(vocabulary, form, beer, params.tastingId);
    const restart = new URLSearchParams(tapSuffix(tapNumber(form.tap ?? "")));
    if (draft.isPublic !== undefined) restart.set("public", draft.isPublic ? "1" : "0");
    const bars = (beer ? axes : otherAxes).flatMap<{ label: string; value: string }>((axis) => {
      const { label, stops } = TASTING_AXES[axis];
      const stop = draft.choices.stops[axis];
      if (stop !== undefined) return [{ label, value: stops[stop] }];
      return draft.choices.cleared?.includes(axis) ? [{ label, value: "Cleared" }] : [];
    });
    renderAdmin(
      d,
      response,
      request,
      context,
      "/admin/tasting-conflict",
      "Tasting",
      "/admin/beverages",
      {
        httpStatus: 409,
        header: { title: "Tasting draft for " + beverage.name },
        message,
        bars,
        words: draft.none ? [...(draft.choices.words ?? []), "None of these"] : draft.choices.words,
        stillGreen: draft.stillGreen,
        note: draft.note,
        flavorHref: path + "/flavor",
        newHref: path + "/taste" + (restart.size ? "?" + restart.toString() : ""),
      },
    );
  }
  function draw(
    pageRequest: AdminPageRequest,
    form?: Form,
    error?: TastingError,
    editStyle?: boolean,
  ) {
    const { request, response, context, params } = pageRequest;
    const id = params.id!,
      path = base(id);
    const query = requestUrl(request).searchParams;
    const edit = form ? params.tastingId : (query.get("tasting") ?? undefined);
    const tap = tapNumber(form ? (form.tap ?? "") : (query.get("tap") ?? ""));
    const detail = d.beverageService.getBeverage(id);
    const presentation = detail.effectivePresentation;
    const beer = presentation.beverageType === "beer";
    const previous = service.latest(id);
    const parsed = form ? parseForm(vocabulary, form, beer, edit) : null;
    if (
      edit !== undefined &&
      (previous?.id !== edit || (parsed && parsed.revision !== previous.updatedAt))
    ) {
      if (form) {
        showConflict(pageRequest, form, "This tasting has changed or is no longer the latest.");
        return;
      }
      redirect(
        response,
        messageLocation(path + "/flavor", "error", "Only the latest tasting can be changed."),
      );
      return;
    }
    const defaults = service.guidanceDefaults();
    const start = switchValue(query, "start") === true;
    const setup = !edit && !parsed && !start;
    const isPublic = edit
      ? previous!.isPublic
      : (parsed?.isPublic ?? switchValue(query, "public") ?? true);
    const recipeSwitch = switchValue(query, "recipe") ?? (start ? false : defaults.showRecipe);
    const styleSwitch = switchValue(query, "style") ?? (start ? false : defaults.showStyle);
    const showRecipe = beer && (parsed ? !parsed.opening.hidden : !!edit || recipeSwitch);
    const styleOverride = beer ? service.styleOverride(id) : null;
    const autoStyle = beer ? matchStyle(presentation.style) : undefined;
    const matched = styleByCode(styleOverride) ?? autoStyle;
    let style = styleSwitch ? matched : undefined;
    if (parsed) style = styleByCode(parsed.styleCode);
    if (editStyle !== undefined) style = editStyle ? matched : undefined;
    const parent = tap
      ? { label: "Tap " + tap, href: "/t/" + tap }
      : { label: presentation.name, href: path + "/flavor" };
    const page = {
      breadcrumbParents: [parent],
      header: { title: "Taste " + presentation.name },
      setup,
      beer,
      isPublic,
      showRecipe,
      styleHref: path + (detail.beverage.ownershipType === "custom" ? "" : "/presentation"),
      styleName: presentation.style,
      path,
      tap,
      style,
      matched,
      edit,
      styleChoice:
        setup && beer
          ? {
              selected: styleOverride,
              automatic: autoStyle,
              options: BEER_STYLES,
              guidance: { showRecipe, showStyle: matched ? styleSwitch : undefined, isPublic },
            }
          : null,
      restartHref:
        path +
        "/taste?" +
        new URLSearchParams({
          ...(tap ? { tap: String(tap) } : {}),
          recipe: showRecipe ? "1" : "0",
          style: style ? "1" : "0",
          public: isPublic ? "1" : "0",
        }).toString(),
      editStyleToggle: !!edit && !!matched,
    };
    const activePath = tap ? "/admin/taps" : "/admin/beverages";
    if (setup) {
      renderAdmin(d, response, request, context, "/admin/taste", "Tasting", activePath, page);
      return;
    }
    const { flavor: r } = d.storyService.getRecipeFlavor(detail);
    const prefillTasting = !edit && isPublic ? service.latestPublic(id) : previous;
    const o =
      parsed?.opening ??
      opening(r, beer, beer && !showRecipe, !!edit, prefillTasting, detail.sensoryOverrides);
    const taps = assignedTaps(id);
    const fill = (
      taps.find((t) => t.tapNumber === tap) ?? (taps.length === 1 ? taps[0] : undefined)
    )?.activeAssignment?.fillId;
    const display = d.displayService.getSettings();
    const chosen = parsed ? parsed.choices.words : o.selectedWords;
    const picks = chosen ?? [];
    const ranked = r.words.map((w) => w.word);
    const styleWords = showRecipe ? (style?.words ?? []) : [];
    const suggestions = o.hidden
      ? common
      : [...new Set([...ranked, ...styleWords, ...r.unknownDoseWords, ...picks])];
    const rows = (beer ? axes : otherAxes).map((key) => {
      const axis = TASTING_AXES[key];
      const range = style && styleBar(style, key);
      const recipeChanged = !!parsed && (o.shown[key] ?? null) !== r.axes[key].stop;
      return {
        ...axis,
        key,
        shown: showRecipe ? o.shown[key] : undefined,
        selected: (parsed?.choices.stops ?? o.selected)[key],
        skipped: (edit && !previous?.axes[key]) || o.folded?.includes(key),
        cleared: parsed?.choices.cleared?.includes(key),
        reason: showRecipe
          ? recipeChanged
            ? "The recipe changed. This form keeps the original estimate."
            : flavorReason(key, r.axes[key], unitSystemOf(display))
          : null,
        style: range && {
          first: range[0],
          last: range[1],
          sentence: range[2],
          label:
            range[0] === range[1]
              ? axis.stops[range[0]]
              : axis.stops[range[0]] + " to " + axis.stops[range[1]],
        },
      };
    });
    const fields: Record<string, string> = {
      id: parsed?.id ?? edit ?? randomUUID(),
      fill: parsed ? (parsed.fillId ?? "") : edit ? (previous?.fillId ?? "") : (fill ?? ""),
      tap: tap ? String(tap) : "",
      hidden: o.hidden ? "1" : "0",
      public: isPublic ? "1" : "0",
      style: style?.code ?? "",
      initial: o.selectedWords === null ? "" : o.selectedWords.join(",") || "none",
      order: picks.slice(0, 3).join(","),
      top: o.top.join(","),
    };
    if (edit) fields.revision = parsed?.revision ?? previous!.updatedAt;
    else if (!o.hidden && (!parsed || parsed.prefill !== undefined)) {
      const prefill = parsed
        ? parsed.prefill
        : prefillTasting && { id: prefillTasting.id, revision: prefillTasting.updatedAt };
      fields.prefillId = prefill?.id ?? "";
      fields.prefillRevision = prefill?.revision ?? "";
    }
    if (o.folded?.length) fields.more = o.folded.join(",");
    for (const row of rows) {
      const shown = o.shown[row.key];
      if (showRecipe && shown !== undefined) fields["shown_" + row.key] = String(shown);
      if (o.selected[row.key] !== undefined)
        fields["initial_" + row.key] = String(o.selected[row.key]);
    }
    renderAdmin(d, response, request, context, "/admin/taste", "Tasting", activePath, {
      ...page,
      error,
      hidden: o.hidden,
      abv:
        (style || showRecipe || !beer) && presentation.abv !== null
          ? styleNumber(presentation.abv)
          : null,
      ibu: showRecipe && presentation.ibu !== null ? styleNumber(presentation.ibu) : null,
      styleSummary: style && styleRangeLine(style, presentation, showRecipe),
      previous: prefillTasting ? timestampLabel(prefillTasting.tastedAt, display.timeZone) : null,
      action: path + "/tastings" + (edit ? "/" + edit : ""),
      fields: Object.entries(fields).map(([name, value]) => ({ name, value })),
      bars: rows,
      fold: service.count() >= 3,
      suggestions,
      extra: vocabulary.filter((w) => !suggestions.includes(w)),
      picks,
      none: parsed ? parsed.none : chosen?.length === 0,
      tinted: showRecipe ? ranked.slice(0, 5) : [],
      styleWords,
      top: o.top,
      reasons: showRecipe
        ? o.top.join(",") === ranked.slice(0, 3).join(",")
          ? wordReasons(r.words)
          : ["The recipe changed. This form keeps the original suggested words."]
        : [],
      showGreen:
        beer && (o.hidden || (o.shown.hopAroma ?? 0) >= 3 || (edit && previous?.stillGreen)),
      green: parsed ? parsed.stillGreen : edit && previous?.stillGreen,
      note: parsed ? parsed.note : edit ? previous?.note : null,
    });
  }
  registerAdminGet(d, root + "/sensory", (_req, res, _ctx, p) =>
    redirect(res, base(p.id!) + "/flavor"),
  );
  registerAdminGet(d, root + "/taste", (request, response, context, params) => {
    const query = requestUrl(request).searchParams;
    if (query.get("structured") === "1") {
      query.delete("structured");
      const id = requireUuid(params.id, "beverage");
      const tap = tapNumber(query.get("tap") ?? "");
      const fill = assignedTaps(id).find((item) => item.tapNumber === tap)?.activeAssignment
        ?.fillId;
      const setup = new URLSearchParams({ beverage: id, casual: query.toString() });
      if (fill) setup.set("fill", fill);
      return redirect(response, "/admin/tastings/solo/start?" + setup.toString());
    }
    return draw({ request, response, context, params });
  });
  registerAdminAction(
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
      const detail = d.beverageService.getBeverage(id);
      if (detail.effectivePresentation.beverageType !== "beer")
        throw validationError("style", "BJCP tasting styles are available for beer.");
      if (form.style !== "" && !styleByCode(form.style ?? null))
        throw validationError("style", "Choose a BJCP style from the list.");
      service.setStyleOverride(id, form.style || null);
    },
    "BJCP tasting style saved.",
  );
  registerAdminGet(d, root + "/tastings/:tastingId", (request, response, context, params) => {
    const id = params.id!,
      path = base(id),
      tap = tapNumber(requestUrl(request).searchParams.get("tap") ?? "");
    const detail = d.beverageService.getBeverage(id);
    const latest = service.latest(id);
    if (!latest || latest.id !== params.tastingId) {
      if (!service.history(id).some((t) => t.id === params.tastingId)) missing();
      redirect(
        response,
        messageLocation(path + "/flavor", "notice", "A newer tasting is shown now."),
      );
      return;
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
    const parent = tap
      ? { label: "Tap " + tap, href: "/t/" + tap }
      : { label: "Flavor", href: path + "/flavor" };
    renderAdmin(
      d,
      response,
      request,
      context,
      "/admin/tasting-saved",
      "Tasting",
      tap ? "/admin/taps" : "/admin/beverages",
      {
        registry: TASTING_AXES,
        breadcrumbParents: [parent],
        header: { title: detail.effectivePresentation.name },
        notice,
        parent,
        profile,
        previewTitle: publicPreview
          ? "What guests see on Tap " + previewTap!.tapNumber
          : "Full flavor profile",
        summary: publicPreview && !story?.presentation.description ? story?.flavor?.summary : null,
        showFlavorProfile,
        editHref: path + "/taste?tasting=" + latest.id + (tap ? "&tap=" + tap : ""),
      },
    );
  });
  for (const suffix of ["", "/:tastingId", "/:tastingId/delete"]) {
    registerAdminFormPage(d, root + "/tastings" + suffix, {
      notFound: ({ request, response, context }) =>
        renderAdminNotFound(d, response, request, context, requestUrl(request).pathname),
      readFormOptions: { maxFields: 256, maxBytes: 24576 },
      returnPath: (p) => base(p.id!) + "/flavor",
      failure: "The tasting could not be saved.",
      act(form, _ctx, p) {
        const id = requireUuid(p.id, "id"),
          path = base(id);
        const detail = d.beverageService.getBeverage(id);
        if (suffix.endsWith("/delete")) {
          const removed = service.delete(id, p.tastingId!, form.revision);
          return {
            url: messageLocation(
              path + "/flavor",
              "notice",
              removed ? "Tasting deleted." : "This tasting has already been deleted.",
            ),
          };
        }
        if (form.style && !styleByCode(form.style))
          throw validationError(
            "style",
            "That BJCP style is unavailable. Start the tasting again.",
          );
        const { editStyle, ...draft } = form;
        if (editStyle !== undefined) {
          if (!p.tastingId || (editStyle !== "0" && editStyle !== "1"))
            throw validationError("style", "Invalid tasting mode.");
          return { form: draft, editStyle: editStyle === "1" };
        }
        try {
          const result = service.save(
            id,
            draft,
            detail.effectivePresentation.beverageType === "beer",
            p.tastingId,
            () => d.storyService.getRecipeFlavor(detail).flavor.axes,
          );
          if (result.error) return { error: result.error, form: draft };
          return { url: path + "/tastings/" + result.id + tapSuffix(tapNumber(form.tap ?? "")) };
        } catch (error) {
          if (isApplicationError(error) && error.code === "tasting.conflict")
            return { conflict: error.clientMessage, form: draft };
          throw error;
        }
      },
      page(result, page) {
        if (result.url) redirect(page.response, result.url);
        else if (result.conflict) showConflict(page, result.form, result.conflict);
        else draw(page, result.form, result.error, result.editStyle);
      },
    });
  }
}
