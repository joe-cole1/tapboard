import { parseSessionCookie } from "../../../infrastructure/http/security/cookie.ts";
import { reportFailure } from "../../../infrastructure/diagnostics.ts";
import { assertWorkspace } from "../../admin-api/guards.ts";
import { registerFormAction, registerView, requireViewSession } from "./views.ts";
import type { DisplaySettingsService } from "../../display/service.ts";
import type { Scale } from "../../scales/service.ts";
import {
  checkEmptyWeight,
  couldBeKeg,
  LIGHT_KNOWN_WEIGHT_G,
  steadyWithin,
  type ScaleReading,
} from "../../../shared/scales/weighing.ts";
import { ApplicationError } from "../../../shared/errors.ts";
import type { ScaleReadout } from "../../../shared/web/admin-taps.ts";
import type { KegWeighView } from "../../../shared/web/admin-kegs.ts";
import type { RegisterScalePagesDependencies } from "../contracts.ts";
import { actor, cookieValue, requestUrl } from "./context.ts";
import { invalidForm } from "./forms.ts";
import { registerAdminGet } from "./http.ts";
import { sendAdminShell } from "./shell.ts";
import { tapPagePath } from "./tap-detail.ts";
import {
  formUnitSystem,
  measurementFromForm,
  measurementText,
  unitLabel,
  unitSystemOf,
  type UnitSystem,
} from "./units.ts";

type Params = Readonly<Record<string, string>>;

const kegPath = (id: string): string => `/admin/keg-room/kegs/${encodeURIComponent(id)}`;
const scalePath = (tapId: string): string => `/admin/taps/${encodeURIComponent(tapId)}/scale`;
const withQuery = (path: string, query: Readonly<Record<string, string | number>>): string => {
  const text = new URLSearchParams(
    Object.entries(query).map(([name, value]) => [name, String(value)]),
  ).toString();
  return text === "" ? path : `${path}?${text}`;
};

function numberIn(values: { get(name: string): string | null }, name: string): number | null {
  const raw = values.get(name);
  const value = raw === null || raw.trim() === "" ? Number.NaN : Number(raw);
  return Number.isFinite(value) ? value : null;
}

const formValues = (form: Params) => ({ get: (name: string) => form[name] ?? null });

function conflict(code: string, clientMessage: string): ApplicationError {
  return new ApplicationError({ category: "conflict", code, clientMessage });
}

const scaleName = (scale: Scale): string =>
  `Tap ${scale.tapNumber}${scale.tapName ? ` — ${scale.tapName}` : ""}`;

function ageLabel(ageMs: number): string {
  const seconds = Math.round(ageMs / 1_000);
  if (seconds < 120) return `${seconds} seconds ago`;
  const minutes = Math.round(seconds / 60);
  return minutes < 120 ? `${minutes} minutes ago` : `${Math.round(minutes / 60)} hours ago`;
}

/** The big number on a weighing page, and whether to believe it. */
function liveReading(reading: ScaleReading, system: UnitSystem, offFromG?: number): ScaleReadout {
  if (reading.state === "silent")
    return {
      weight: "—",
      tone: "warning",
      state: "No reading",
      detail:
        reading.ageMs === null
          ? "This scale has not sent a weight yet."
          : `The last weight came ${ageLabel(reading.ageMs)}. Check that the scale is on.`,
    };
  const off = offFromG === undefined ? null : reading.value - offFromG;
  return {
    weight: measurementText("weight", reading.value, system),
    couldBeKeg: couldBeKeg(reading.value),
    ...(reading.state === "steady"
      ? { tone: "healthy", state: "Steady" }
      : { tone: "muted", state: "Not steady yet" }),
    detail:
      off === null
        ? null
        : Math.abs(off) <= steadyWithin(offFromG!)
          ? "That is right."
          : `${measurementText("weight", Math.abs(off), system)} too ${off > 0 ? "much" : "little"}.`,
  };
}

/** A reading good enough to use, or why not. */
function usableReading(
  reading: ScaleReading,
  form: Params,
): Exclude<ScaleReading, { state: "silent" }> {
  if (reading.state === "silent")
    throw conflict("scales.silent", "The scale sent no weight lately. Check that it is on.");
  if (reading.state === "moving" && form.anyway !== "true")
    throw conflict(
      "scales.moving",
      "The weight was not steady yet. Wait for “Steady”, or tick “Use it anyway”.",
    );
  return reading;
}

const unitsOf = (displayService: Pick<DisplaySettingsService, "getSettings">): UnitSystem =>
  unitSystemOf(displayService.getSettings());

export function registerScalePages(dependencies: RegisterScalePagesDependencies): void {
  registerWeighing(dependencies);
  registerScaleCheck(dependencies);
}

function registerWeighing(dependencies: RegisterScalePagesDependencies): void {
  const { displayService, fillService, kegService, scaleService } = dependencies;
  const weighPath = (params: Params, form: Params = {}): string =>
    withQuery(`${kegPath(params.id ?? "")}/weigh`, form.tap ? { tap: form.tap } : {});

  const scaleFor = (kegId: string, tapId: string | undefined): Scale => {
    const scale = scaleService.forKeg(kegId).find((item) => item.tapId === tapId);
    if (scale === undefined)
      throw conflict("scales.not_free", "That scale is not free now. Choose another one.");
    return scale;
  };

  function view(id: string, query: URLSearchParams): KegWeighView {
    const { keg } = kegService.getKeg(id);
    const system = unitsOf(displayService);
    const page = `${kegPath(keg.id)}/weigh`;
    const scales = scaleService.forKeg(keg.id);
    const scale =
      scales.find((item) => item.tapId === query.get("tap")) ??
      (scales.length === 1 ? scales[0] : undefined);
    const weightG = numberIn(query, "weight");
    const text = (grams: number) => measurementText("weight", grams, system);
    const answer =
      weightG === null
        ? null
        : checkEmptyWeight({ capacityMl: keg.capacityMl, savedG: keg.currentTareG, weightG });
    return {
      documentTitle: `Weigh Keg ${keg.kegNumber} · Kegs`,
      keg: { id: keg.id, number: keg.kegNumber, updatedAt: keg.updatedAt },
      holds:
        fillService.listFills({ kegId: keg.id }).find((fill) => fill.state !== "ended")
          ?.beverageName ?? null,
      saved: { grams: keg.currentTareG, label: text(keg.currentTareG) },
      choices: scales.map((item) => ({
        label: scaleName(item),
        detail: item.kegId === null ? item.sourceName : `${item.sourceName}, where this keg is`,
        href: withQuery(page, { tap: item.tapId }),
      })),
      scale:
        scale === undefined
          ? null
          : {
              tapId: scale.tapId,
              name: scaleName(scale),
              href: withQuery(page, { tap: scale.tapId }),
              checkHref: scalePath(scale.tapId),
            },
      reading:
        scale === undefined || weightG !== null
          ? null
          : liveReading(scaleService.weigh(scale), system),
      found:
        scale === undefined || weightG === null
          ? null
          : {
              grams: Math.round(weightG),
              label: text(weightG),
              difference:
                Math.round(weightG) === Math.round(keg.currentTareG)
                  ? "the same as saved"
                  : `${text(Math.abs(weightG - keg.currentTareG))} ${weightG > keg.currentTareG ? "heavier" : "lighter"} than saved`,
              isRough: query.get("rough") === "1",
              mustConfirm: answer === "ask",
              refusal: refusalOf(answer),
            },
    };
  }

  registerAdminGet(
    dependencies,
    "/admin/keg-room/kegs/:id/weigh",
    (_request, response, _context, params) => {
      kegService.getKeg(params.id ?? "");
      sendAdminShell(dependencies, response);
    },
  );
  registerView(dependencies, "/api/admin/kegs/:id/view/weigh", (params, request) =>
    view(params.id!, requestUrl(request).searchParams),
  );

  registerFormAction(
    dependencies,
    "/admin/kegs/:id/weigh/read",
    weighPath,
    (form, _context, params) => {
      const { keg } = kegService.getKeg(params.id!);
      const reading = usableReading(scaleService.weigh(scaleFor(keg.id, form.tap)), form);
      return {
        path: withQuery(`${kegPath(keg.id)}/weigh`, {
          tap: form.tap!,
          weight: Math.round(reading.value),
          ...(reading.state === "moving" ? { rough: 1 } : {}),
        }),
        notice: "Weight read. Check it, then save.",
      };
    },
    { apiPath: "/api/admin/kegs/:id/actions/weigh-read" },
  );

  registerFormAction(
    dependencies,
    "/admin/kegs/:id/weigh",
    weighPath,
    (form, context, params) => {
      const { keg } = kegService.getKeg(params.id!);
      const weightG = numberIn(formValues(form), "weight");
      if (weightG === null) return invalidForm("Weigh the keg again.", "weight");
      if (numberIn(formValues(form), "saved") !== keg.currentTareG)
        throw conflict(
          "scales.weight_changed",
          "The saved weight changed since you opened this page. Weigh the keg again.",
        );
      const answer = checkEmptyWeight({
        capacityMl: keg.capacityMl,
        savedG: keg.currentTareG,
        weightG,
      });
      const refusal = refusalOf(answer);
      if (refusal !== null) return invalidForm(refusal, "weight");
      if (answer === "ask" && form.confirmed !== "true")
        return invalidForm("Tick the box to say that the keg is empty.", "confirmed");
      const scale = scaleService.list().find((item) => item.tapId === form.tap);
      kegService.updateKeg(
        keg.id,
        {
          currentTareG: Math.round(weightG),
          reason: scale === undefined ? "Weighed" : `Weighed on Tap ${scale.tapNumber}`,
        },
        actor(context),
      );
      return {
        path: kegPath(keg.id),
        notice: `Empty weight saved: ${measurementText("weight", weightG, unitsOf(displayService))}.`,
      };
    },
    {
      record: (params) => {
        const { currentTareG, updatedAt } = kegService.getKeg(params.id!).keg;
        return { current: { currentTareG }, revision: updatedAt };
      },
    },
  );
}

/** Why a weight can't be an empty keg's, or null when it can. */
function refusalOf(answer: ReturnType<typeof checkEmptyWeight> | null): string | null {
  if (answer === "too_light")
    return "That is too light for an empty keg. Is it on the scale? Some scales take the keg's weight off themselves; those need no empty weight, so leave it as it is.";
  if (answer === "too_heavy")
    return "That is too heavy for an empty keg of this size. Is there still beer in it, or something else on the scale?";
  return null;
}

function registerScaleCheck(dependencies: RegisterScalePagesDependencies): void {
  const { displayService, kegService, scaleService, tapService } = dependencies;

  /** The scale, if it can be checked now. Under a keg, only once the Tap's level is paused. */
  const scaleFor = (tapId: string, key: string | undefined, sourceId?: string): Scale => {
    const scale = scaleService.forTap(tapId, sourceId || undefined);
    if (scale === undefined)
      throw conflict("scales.none", "This Tap has no scale that sends a weight.");
    if (scale.kegId !== null && scale.pausedAt === null)
      throw conflict("scales.not_started", "Start the check first, so the display stays right.");
    if (key !== scale.key)
      throw conflict(
        "scales.changed",
        "This scale or its mapping changed since you started. Start the check again.",
      );
    return scale;
  };

  function view(tap: ReturnType<typeof tapService.getTap>, query: URLSearchParams) {
    const system = unitsOf(displayService);
    const choices = scaleService.forTapCheck(tap.id);
    const source = query.get("source");
    const scale = source === null ? choices[0] : choices.find((item) => item.sourceId === source);
    const selection = source === null ? {} : { source };
    const text = (grams: number) => measurementText("weight", grams, system);
    const mustStart = scale !== undefined && scale.kegId !== null && scale.pausedAt === null;
    const isSame = query.get("on") === scale?.key;
    const empty = isSame ? numberIn(query, "empty") : null;
    const loaded = isSame ? numberIn(query, "loaded") : null;
    const knownG = numberIn(query, "known");
    const result =
      scale === undefined || empty === null || loaded === null || knownG === null
        ? undefined
        : scaleService.check(scale, { empty, loaded, knownG });
    const step =
      scale === undefined
        ? "none"
        : mustStart
          ? "start"
          : query.get("saved") === "1" && knownG !== null && (!query.has("on") || isSame)
            ? "verify"
            : result !== undefined
              ? "result"
              : empty !== null
                ? "known"
                : "empty";
    const row = scale?.mapping?.row;
    return {
      documentTitle: `Check the scale · Tap ${tap.tapNumber}`,
      breadcrumbParents: [{ label: `Tap ${tap.tapNumber}`, href: tapPagePath(tap.id, "sensors") }],
      tap: {
        id: tap.id,
        number: tap.tapNumber,
        href: tapPagePath(tap.id, "sensors"),
        paused: tap.levelPausedAt !== null,
        pausedAt: tap.levelPausedAt,
        beverageName: tap.activeAssignment?.beverageName ?? null,
      },
      step,
      choices: choices.map((item) => ({
        id: item.sourceId,
        label: item.sourceName,
        href: withQuery(scalePath(tap.id), { source: item.sourceId }),
      })),
      interrupted: query.has("on") && !isSame,
      startOverHref: withQuery(scalePath(tap.id), selection),

      // The same step again, without the message a form left in the address.
      againHref: withQuery(
        scalePath(tap.id),
        Object.fromEntries([...query].filter(([name]) => name !== "notice" && name !== "error")),
      ),
      units: { system, weight: unitLabel("weight", system) },
      scale:
        scale === undefined
          ? null
          : { name: scale.sourceName, key: scale.key, sourceId: scale.sourceId },
      empty,
      loaded,
      knownG,
      reading:
        scale === undefined || mustStart || step === "result"
          ? null
          : checkReading(scale, system, step === "verify" ? knownG! : undefined),
      result:
        result === undefined
          ? null
          : {
              isRight: result.isRight,
              emptyLabel: text(result.emptyG),
              knownLabel: text(knownG!),
              shownLabel: text(knownG! + result.errorG),
              isLight: knownG! < LIGHT_KNOWN_WEIGHT_G,
              hasMapping: row !== undefined,
              scale: result.scale,
              offset: result.offset,
              before: row === undefined ? null : { scale: row.scale, offset: row.offset },
              // What to do on a device that converts its own numbers.
              zeroIsOff: Math.abs(result.emptyG) > steadyWithin(0),
              factor: Number(result.scale.toPrecision(5)),
            },
    };
  }

  function checkReading(scale: Scale, system: UnitSystem, expected?: number) {
    const shown = scaleService.weigh(scale);
    const input = scale.mapping === null ? shown : scaleService.readInput(scale);
    return liveReading(
      shown.state === "silent" || input.state === "silent"
        ? { state: "silent", ageMs: input.ageMs }
        : { ...shown, state: input.state },
      system,
      expected,
    );
  }

  registerAdminGet(
    dependencies,
    "/admin/taps/:id/scale",
    (_request, response, _context, params) => {
      tapService.getTap(params.id ?? "");
      sendAdminShell(dependencies, response);
    },
  );
  registerView(dependencies, "/api/admin/taps/:id/scale", (params, request) =>
    view(tapService.getTap(params.id!), requestUrl(request).searchParams),
  );

  dependencies.router.get("/api/admin/scales/events", (request, response) => {
    requireViewSession(dependencies, request);
    const query = requestUrl(request).searchParams;
    assertWorkspace(query.get("workspace"), dependencies.publicShell?.workspace ?? "live");
    const tap = tapService.getTap(query.get("tap") ?? "");
    const keg = query.has("keg") ? kegService.getKeg(query.get("keg")).keg : null;
    const source = query.get("source") ?? "";
    const key = query.get("on");
    const expected = numberIn(query, "known") ?? undefined;
    const system = unitsOf(displayService);
    const token = cookieValue(request, parseSessionCookie)!;
    // Null once the page has to choose its scale again.
    const current = (): ScaleReadout | null => {
      if (keg !== null) {
        const scale = scaleService.forKeg(keg.id).find((item) => item.tapId === tap.id);
        return scale === undefined ? null : liveReading(scaleService.weigh(scale), system);
      }
      const scale = scaleService.forTap(tap.id, source);
      return scale === undefined || scale.key !== key
        ? null
        : checkReading(scale, system, expected);
    };
    const read = (): { reading: ScaleReadout | null } => {
      try {
        return { reading: current() };
      } catch (error) {
        reportFailure(error, {
          operation: "admin.scale.reading",
          ...(dependencies.logger ? { logger: dependencies.logger } : {}),
        });
        return {
          reading: {
            weight: "—",
            state: "No reading",
            tone: "warning",
            detail: "The reading is temporarily unavailable.",
          },
        };
      }
    };
    if (
      !dependencies.liveUpdates?.connectAdminScale(response, token, read) &&
      !response.headersSent
    ) {
      throw conflict(
        "scales.disconnected",
        "The scale stream could not be opened. Refresh and try again.",
      );
    }
  });

  const selected = (form: Params) => (form.source ? { source: form.source } : {});
  const post = (
    step: string,
    handler: Parameters<typeof registerFormAction>[3],
    returnPath: (params: Params, form: Params) => string = (params, form) =>
      withQuery(scalePath(params.id ?? ""), selected(form)),
    validate?: (form: Params, params: Params) => void,
  ): void =>
    registerFormAction(dependencies, `/admin/taps/:id/scale/${step}`, returnPath, handler, {
      apiPath: `/api/admin/taps/:id/scale/${step}`,
      ...(validate === undefined ? {} : { validate }),
    });

  post("start", (form, context, params) => {
    const scale = scaleService.forTap(params.id!, form.source || undefined);
    if (scale === undefined)
      throw conflict("scales.none", "This Tap has no scale that sends a weight.");
    if (form.on !== undefined && form.on !== scale.key)
      throw conflict("scales.changed", "This scale changed. Reload before starting the check.");
    if (scale.pausedAt === null) scaleService.start(scale, actor(context));
    return { notice: "The keg level is paused. Now you can lift the keg off." };
  });

  post("empty", (form, _context, params) => {
    const scale = scaleFor(params.id!, form.on, form.source);
    const reading = usableReading(scaleService.readInput(scale), form);
    const shown = scaleService.weigh(scale);
    if (shown.state !== "silent" && couldBeKeg(shown.value) && form.nothingOn !== "true")
      return invalidForm(
        "That is as heavy as a keg. Take everything off the scale, or confirm that nothing is on it.",
        "nothingOn",
      );
    return {
      path: withQuery(scalePath(params.id!), {
        ...selected(form),
        on: scale.key,
        empty: reading.value,
      }),
      notice: "Empty scale read.",
    };
  });

  post(
    "known",
    (form, _context, params) => {
      const scale = scaleFor(params.id!, form.on, form.source);
      const empty = numberIn(formValues(form), "empty");
      if (empty === null) return invalidForm("Start the check again.", "empty");
      const knownG = measurementFromForm("weight", form.known ?? "", formUnitSystem(form));
      if (!(knownG > 0)) return invalidForm("Type how much the weight weighs.", "known");
      const loaded = usableReading(scaleService.readInput(scale), form).value;
      if (scaleService.check(scale, { empty, loaded, knownG }) === undefined)
        throw conflict(
          "scales.unnoticed",
          "The scale hardly noticed that weight. Put it on the scale, and check the unit in the scale's mapping.",
        );
      return {
        path: withQuery(scalePath(params.id!), {
          ...selected(form),
          on: scale.key,
          empty,
          loaded,
          known: knownG,
        }),
        notice: "Weight read.",
      };
    },
    (params, form) =>
      withQuery(scalePath(params.id ?? ""), {
        ...selected(form),
        ...(form.on && form.empty ? { on: form.on, empty: form.empty } : {}),
      }),
  );

  post("correct", (form, context, params) => {
    const scale = scaleFor(params.id!, form.on, form.source);
    const values = formValues(form);
    const empty = numberIn(values, "empty");
    const loaded = numberIn(values, "loaded");
    const knownG = numberIn(values, "known");
    const result =
      empty === null || loaded === null || knownG === null
        ? undefined
        : scaleService.check(scale, { empty, loaded, knownG });
    if (result === undefined) return invalidForm("Start the check again.");
    scaleService.correct(scale, result, actor(context));
    const current = scaleService.forTap(params.id!, form.source || undefined);
    return {
      path: withQuery(scalePath(params.id!), {
        ...selected(form),
        ...(current ? { on: current.key } : {}),
        saved: 1,
        known: knownG!,
      }),
      notice: "Correction saved.",
    };
  });

  post(
    "done",
    (_form, context, params) => {
      const wasPaused = tapService.getTap(params.id!).levelPausedAt !== null;
      scaleService.finish(params.id!, actor(context));
      return {
        path: tapPagePath(params.id!, "sensors"),
        notice: wasPaused
          ? "Scale check finished. The next steady weight is the new keg level."
          : "Scale check finished.",
      };
    },
    undefined,
    (form, params) => {
      if (form.pause !== (tapService.getTap(params.id!).levelPausedAt ?? "")) {
        throw conflict("scales.changed", "This scale check changed. Reopen it before finishing.");
      }
    },
  );
}
