import { hasFlavorProfileContent } from "../../story/profile.ts";
import { randomUUID } from "node:crypto";
import { renderAdminNotFound } from "./not-found.ts";
import { redirect } from "../../../infrastructure/http/html.ts";
import { ApplicationError } from "../../../shared/errors.ts";
import { requireUuid, validationError } from "../../../shared/validation.ts";
import { axes, common, opening, otherAxes, vocabulary } from "../../tasting/answers.ts";
import { parseForm, type Form } from "../../tasting/tasting-validation.ts";
import { TASTING_AXES } from "../../story/flavor/recipe-flavor.ts";
import type { WebRouteDependencies } from "../contracts.ts";
import { registerAdminGet, registerAdminFormPage, type AdminPageRequest } from "./http.ts";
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
  function draw(
    { request, response, context, params }: AdminPageRequest,
    form?: Form,
    error?: string,
  ) {
    const id = params.id!,
      path = base(id);
    const query = requestUrl(request).searchParams;
    const edit = form ? params.tastingId : (query.get("tasting") ?? undefined);
    const tap = tapNumber(form ? (form.tap ?? "") : (query.get("tap") ?? ""));
    const detail = d.beverageService.getBeverage(id);
    const presentation = detail.effectivePresentation;
    const beer = presentation.beverageType === "beer";
    const previous = service.latest(id);
    if (edit !== undefined && previous?.id !== edit) {
      redirect(
        response,
        messageLocation(path + "/flavor", "error", "Only the latest tasting can be changed."),
      );
      return;
    }
    const details = d.storyService.getAdminBeverageGuidance(id).flavorDetails!;
    const r = details.recipe;
    const parsed = form ? parseForm(form, beer, edit) : null;
    const hide = query.get("hide");
    if (hide !== null && (hide !== "1" || edit)) throw validationError("hide", "Invalid mode");
    const o =
      parsed?.opening ??
      opening(r, beer, details.noRecipe, hide === "1", !!edit, previous, detail.sensoryOverrides);
    const taps = assignedTaps(id);
    const fill = (
      taps.find((t) => t.tapNumber === tap) ?? (taps.length === 1 ? taps[0] : undefined)
    )?.activeAssignment?.fillId;
    const display = d.displayService.getSettings();
    const chosen = parsed ? parsed.choices.words : o.selectedWords;
    const picks = chosen ?? [];
    const ranked = r.words.map((w) => w.word);
    const suggestions = o.hidden
      ? common
      : [...new Set([...ranked, ...r.unknownDoseWords, ...picks])];
    const rows = (beer ? axes : otherAxes).map((key) => ({
      ...TASTING_AXES[key],
      key,
      shown: o.shown[key],
      selected: (parsed?.choices.stops ?? o.selected)[key],
      skipped: edit && !previous?.axes[key],
      reason: flavorReason(key, r.axes[key], unitSystemOf(display)),
    }));
    const fields: Record<string, string> = {
      id: parsed?.id ?? edit ?? randomUUID(),
      fill: parsed ? (parsed.fillId ?? "") : edit ? (previous?.fillId ?? "") : (fill ?? ""),
      tap: tap ? String(tap) : "",
      hidden: o.hidden ? "1" : "0",
      more: o.more.join(","),
      initial: o.selectedWords === null ? "" : o.selectedWords.join(",") || "none",
      order: picks.slice(0, 3).join(","),
      top: o.top.join(","),
    };
    if (edit) fields.revision = previous!.updatedAt;
    for (const row of rows) {
      if (row.shown !== undefined) fields["shown_" + row.key] = String(row.shown);
      if (o.selected[row.key] !== undefined)
        fields["initial_" + row.key] = String(o.selected[row.key]);
    }
    const parent = tap
      ? { label: "Tap " + tap, href: "/t/" + tap }
      : { label: presentation.name, href: path + "/flavor" };
    renderAdmin(
      d,
      response,
      request,
      context,
      "/admin/taste",
      "Tasting",
      tap ? "/admin/taps" : "/admin/beverages",
      {
        breadcrumbParents: [parent],
        header: { title: "Taste " + presentation.name },
        presentation,
        beer,
        error,
        edit,
        styleHref: path + (detail.beverage.ownershipType === "custom" ? "" : "/presentation"),
        path,
        tap,
        hidden: o.hidden,
        previous: previous ? timestampLabel(previous.tastedAt, display.timeZone) : null,
        action: path + "/tastings" + (edit ? "/" + edit : ""),
        fields: Object.entries(fields).map(([name, value]) => ({ name, value })),
        bars: rows.filter((b) => !o.more.includes(b.key)),
        more: rows.filter((b) => o.more.includes(b.key)),
        fold: service.count() >= 3,
        suggestions,
        extra: vocabulary.filter((w) => !suggestions.includes(w)),
        picks,
        none: parsed ? parsed.none : chosen?.length === 0,
        tinted: o.hidden ? [] : ranked.slice(0, 5),
        top: o.top,
        reasons: wordReasons(r.words),
        showGreen:
          beer && (o.hidden || (o.shown.hopAroma ?? 0) >= 3 || (edit && previous?.stillGreen)),
        green: parsed ? parsed.stillGreen : edit && previous?.stillGreen,
        note: parsed ? parsed.note : edit ? previous?.note : null,
      },
    );
  }
  registerAdminGet(d, root + "/sensory", (_req, res, _ctx, p) =>
    redirect(res, base(p.id!) + "/flavor"),
  );
  registerAdminGet(d, root + "/taste", (request, response, context, params) =>
    draw({ request, response, context, params }),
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
    const profile = d.storyService.getBeverageGuidance(id).flavorProfile;
    const showFlavorProfile = hasFlavorProfileContent(profile);
    const taps = assignedTaps(id).filter((t) => t.enabled);
    const visible = taps.filter((t) =>
      hasFlavorProfileContent(d.storyService.getStory(t.id)?.flavorProfile),
    );
    const notice = !showFlavorProfile
      ? null
      : !taps.length
        ? "Guests will see it once this is on tap."
        : !visible.length
          ? "Guests can't see this while it's a mystery."
          : visible.length === taps.length
            ? "Guests see it on the Story now."
            : "Guests see it on revealed Taps. It stays hidden on Mystery Taps.";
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
        showFlavorProfile,
        editHref: path + "/taste?tasting=" + latest.id + (tap ? "&tap=" + tap : ""),
      },
    );
  });
  for (const suffix of ["", "/:tastingId", "/:tastingId/delete"]) {
    registerAdminFormPage(d, root + "/tastings" + suffix, {
      notFound: ({ request, response, context }) =>
        renderAdminNotFound(d, response, request, context, requestUrl(request).pathname),
      readFormOptions: { maxFields: 256, maxBytes: 16384 },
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
        const result = service.save(
          id,
          form,
          detail.effectivePresentation.beverageType === "beer",
          p.tastingId,
        );
        if (result.error) return { error: result.error, form };
        return { url: path + "/tastings/" + result.id + tapSuffix(tapNumber(form.tap ?? "")) };
      },
      page(result, page) {
        if (result.url) redirect(page.response, result.url);
        else draw(page, result.form, result.error);
      },
    });
  }
}
