import type { IncomingMessage } from "node:http";
import { sendJson } from "../../../infrastructure/http/error-mapper.ts";
import {
  CLEAR_OLD_BROWSER_COOKIE,
  parseBrowserCookie,
} from "../../../infrastructure/http/security/cookie.ts";
import type { SystemView } from "../../../shared/web/admin-system.ts";
import { wholePoint } from "../../../shared/judging/scoring.ts";
import { connectionsBadge } from "./connection-presentation.ts";
import { CURRENT_SCHEMA_VERSION } from "../../../infrastructure/database/migrations.ts";
import { clientAddress } from "../../../infrastructure/http/security/client-address.ts";
import { ApplicationError } from "../../../shared/errors.ts";
import { APPLICATION_VERSION } from "../../../infrastructure/version.ts";
import type { SystemService } from "../../system/index.ts";
import { registerAdminGet, autosaveFieldStrings, validationFieldsFor } from "./http.ts";
import { actor, cookieValue, type AdminContext } from "./context.ts";
import { sendAdminShell } from "./shell.ts";
import {
  actionForm,
  readAction,
  registerFormAction,
  registerView,
  requireRevision,
  revisionOfValues,
} from "./views.ts";
import { invalidForm } from "./forms.ts";
import { timestampLabel } from "./presentation.ts";
import {
  formUnitSystem,
  measurementFromForm,
  measurementInput,
  unitLabel,
  unitSystemOf,
  type UnitSystem,
} from "./units.ts";
import { TIME_ZONES } from "../../../shared/time-zone.ts";
import type {
  RegisterSystemPagesDependencies,
  RegisterSystemMutationsDependencies,
  RequireSystemServiceDependencies,
} from "../contracts.ts";

export interface TimeZoneOption {
  readonly value: string;
  readonly label: string;
  readonly selected: boolean;
}

/**
 * The time zone select: UTC first, then every zone under its region ("America"), labelled
 * by the rest of its name ("New York", "North Dakota / New Salem").
 */
export function timeZoneGroups(
  selected: string,
): readonly { readonly label: string; readonly options: readonly TimeZoneOption[] }[] {
  const groups = new Map<string, TimeZoneOption[]>();
  for (const zone of TIME_ZONES) {
    const slash = zone.indexOf("/");
    const region = slash === -1 ? zone : zone.slice(0, slash);
    const label =
      slash === -1
        ? zone
        : zone
            .slice(slash + 1)
            .replaceAll("_", " ")
            .replaceAll("/", " / ");
    const options = groups.get(region) ?? [];
    options.push({ value: zone, label, selected: zone === selected });
    groups.set(region, options);
  }
  return [...groups].map(([label, options]) => ({ label, options }));
}

/** The settings of this page that store no revision, as its forms show them. */
function calculationView(
  service: SystemService,
  unitSystem: UnitSystem,
): Omit<SystemView["calculation"], "servingUnit" | "units"> {
  const calculation = service.getCalculationSettings();
  return {
    revision: revisionOfValues(calculation),
    fallbackFg: String(calculation.fallbackFg),
    servingSize: measurementInput("pourVolume", calculation.servingSizeMl, unitSystem),
  };
}

function tastingView({
  tastingService,
}: Pick<RegisterSystemPagesDependencies, "tastingService">): SystemView["tasting"] {
  const { showRecipe: recipe, showStyle: style } = tastingService.guidanceDefaults();
  return { revision: revisionOfValues({ recipe, style }), recipe, style };
}

function guestRetentionView({
  partyJudgingService,
}: Pick<RegisterSystemPagesDependencies, "partyJudgingService">): SystemView["guestRetention"] {
  const days = String(partyJudgingService.defaults() ?? "");
  return { revision: `days:${days}`, days };
}

function systemView(
  dependencies: RegisterSystemPagesDependencies,
  request: IncomingMessage,
): SystemView {
  const service = requireSystemService(dependencies);
  const { counts, retention, storage } = service.getDiagnostics();
  const isReady = dependencies.isReady?.() ?? true;
  const display = dependencies.displayService.getSettings();
  const unitSystem = unitSystemOf(display);
  const clients = dependencies.liveUpdates.stats();
  const policy = dependencies.authService.getSessionPolicy();
  const fact = (label: string, value: string | number) => ({ label, value: String(value) });
  return {
    badge: isReady
      ? { label: "Ready", tone: "healthy" }
      : { label: "Unavailable", tone: "degraded" },
    status: [
      fact("Version", APPLICATION_VERSION),
      fact("Database version", CURRENT_SCHEMA_VERSION),
      fact(
        "Connections",
        connectionsBadge(
          dependencies.dashboardService.getHeader().connectivity,
          dependencies.connectionService.list(),
        ).label,
      ),
      fact("Open displays", clients.public.clients),
      fact("Open Admin pages", clients.admin.clients),
      fact(
        "Database size",
        `${((storage.pageCount * storage.pageSizeBytes) / 1_000_000).toFixed(1)} MB`,
      ),
    ],
    records: [
      fact("Activity log entries", counts.activity),
      fact("Individual readings", counts.rawTelemetry),
      fact("Duplicate checks", counts.ingestReceipts),
      fact("Hourly and daily averages", counts.telemetryRollups),
      fact("Deliveries waiting", counts.outboxPending),
      fact("Deliveries sending now", counts.outboxLeased),
      fact("Deliveries trying again", counts.outboxRetry),
      fact("Finished deliveries", counts.outboxTerminal),
      fact(
        "Last cleanup",
        retention.lastOutcome === "completed"
          ? "Finished"
          : retention.lastOutcome === "failed"
            ? "Failed. Tapboard will try again."
            : "Not yet",
      ),
    ],
    lastCleanup:
      retention.lastRunAt === null
        ? null
        : {
            datetime: retention.lastRunAt,
            label: timestampLabel(retention.lastRunAt, display.timeZone),
          },
    calculation: {
      ...calculationView(service, unitSystem),
      servingUnit: unitLabel("pourVolume", unitSystem),
      units: unitSystem,
    },
    tasting: tastingView(dependencies),
    guestRetention: guestRetentionView(dependencies),
    units: {
      revision: display.revision,
      unitSystem,
      showServingTemperature: display.showServingTemperature,
      timeZones: timeZoneGroups(display.timeZone),
    },
    sessions: {
      revision: policy.revision,
      inactivityMinutes: String(policy.inactivityMs / 60_000),
      absoluteMinutes: String(policy.absoluteMs / 60_000),
    },
    browserAddress: clientAddress(request, dependencies.trustedProxies),
  };
}

const SYSTEM = "/admin/system";

export function registerSystemPages(dependencies: RegisterSystemPagesDependencies): void {
  registerAdminGet(dependencies, SYSTEM, (_request, response) => {
    requireSystemService(dependencies);
    sendAdminShell(dependencies, response);
  });
  registerView(dependencies, "/api/admin/system/view", (_params, request) =>
    systemView(dependencies, request),
  );
}

export function registerSystemMutations(dependencies: RegisterSystemMutationsDependencies): void {
  const calculationFields = ["fallbackFg", "servingSizeMl", "units"] as const;
  const calculation = (units: UnitSystem) =>
    calculationView(requireSystemService(dependencies), units);
  const saveCalculation = (form: Readonly<Record<string, string>>, context: AdminContext) => {
    systemFormFields(form, calculationFields);
    const service = requireSystemService(dependencies);
    const units = formUnitSystem(form);
    systemFormNumber(form, "servingSizeMl");
    service.updateCalculationSettings(
      {
        fallbackFg: systemFormNumber(form, "fallbackFg"),
        servingSizeMl: measurementFromForm(
          "pourVolume",
          form.servingSizeMl!,
          units,
          service.getCalculationSettings().servingSizeMl,
        ),
      },
      { sessionId: context.session.id },
    );
    const saved = calculation(units);
    return {
      resource: { fallbackFg: Number(saved.fallbackFg), servingSizeMl: saved.servingSize },
      revision: saved.revision,
    };
  };
  registerFormAction(
    dependencies,
    "/admin/system/calculation",
    SYSTEM,
    (form, context) => {
      saveCalculation(form, context);
    },
    {
      notice: "Default values saved.",
      validate: (form) => requireRevision(form, calculation("metric").revision),
      autosave: {
        handle: (body, context) =>
          saveCalculation(autosaveFieldStrings(body, calculationFields), context),
        current: () => ({
          current: requireSystemService(dependencies).getCalculationSettings(),
          revision: calculation("metric").revision,
        }),
        validationFields: validationFieldsFor(calculationFields),
      },
    },
  );
  const tastingFields = ["recipe", "style"] as const;
  const saveTastingDefaults = (form: Readonly<Record<string, string>>) => {
    systemFormFields(
      form,
      tastingFields.filter((field) => form[field] !== undefined),
    );
    for (const field of tastingFields) {
      if (form[field] !== undefined && form[field] !== "true" && form[field] !== "false") {
        invalidForm("Invalid default.", field);
      }
    }
    dependencies.tastingService.updateGuidanceDefaults({
      showRecipe: form.recipe === "true",
      showStyle: form.style === "true",
    });
    const { revision, ...resource } = tastingView(dependencies);
    return { resource, revision };
  };
  const tastingSaved = "Tasting defaults saved.";
  registerFormAction(
    dependencies,
    "/admin/system/tasting",
    SYSTEM,
    (form) => {
      saveTastingDefaults(form);
    },
    {
      notice: tastingSaved,
      validate: (form) => requireRevision(form, tastingView(dependencies).revision),
      autosave: {
        handle: (body) => ({
          ...saveTastingDefaults(autosaveFieldStrings(body, tastingFields)),
          message: tastingSaved,
        }),
        current: () => {
          const { revision, ...current } = tastingView(dependencies);
          return { current, revision };
        },
        validationFields: validationFieldsFor(tastingFields),
      },
    },
  );
  /** Empty keeps guest access until it is revoked. */
  const saveGuestRetention = (days: string) => {
    const value = days === "" ? null : wholePoint(days, 36500, "days");
    if (value === 0) invalidForm("Enter a positive number of days or leave it empty.", "days");
    dependencies.partyJudgingService.setDefaults(value);
  };
  const guestRetentionSaved = "Guest access default saved.";
  registerFormAction(
    dependencies,
    "/admin/system/guest-retention",
    SYSTEM,
    (form) => {
      saveGuestRetention(form.days ?? invalidForm("Complete all fields before saving.", "days"));
    },
    {
      notice: guestRetentionSaved,
      validate: (form) => requireRevision(form, guestRetentionView(dependencies).revision),
      autosave: {
        handle: (body) => {
          const { days } = autosaveFieldStrings(body, ["days"]);
          saveGuestRetention(days ?? invalidForm("Complete all fields before saving.", "days"));
          const { revision, ...resource } = guestRetentionView(dependencies);
          return { resource, revision, message: guestRetentionSaved };
        },
        current: () => {
          const { revision, ...current } = guestRetentionView(dependencies);
          return { current, revision };
        },
        validationFields: validationFieldsFor(["days"]),
      },
    },
  );
  const sessionPolicyFields = [
    "inactivityMinutes",
    "absoluteMinutes",
    "updatedAt",
    "expectedRevision",
  ] as const;
  const saveSessionPolicy = (
    { updatedAt, ...fields }: Readonly<Record<string, string>>,
    context: AdminContext,
  ) => {
    // The page's own saves name the revision `updatedAt`, as every form of the console does.
    const form = updatedAt === undefined ? fields : { ...fields, expectedRevision: updatedAt };
    systemFormFields(form, ["inactivityMinutes", "absoluteMinutes", "expectedRevision"]);
    // The auth service checks these too, but reports one message for both fields; checking
    // here names the field that is wrong. The bounds match the inputs' min and max.
    const lifetime = (field: string) => {
      const milliseconds = systemDurationMinutes(form, field);
      if (milliseconds < 60_000 || milliseconds > 525_600 * 60_000) {
        invalidForm("Use one minute to one year (525,600 minutes).", field);
      }
      return milliseconds;
    };
    const inactivityMs = lifetime("inactivityMinutes");
    const absoluteMs = lifetime("absoluteMinutes");
    if (inactivityMs > absoluteMs) {
      invalidForm(
        "Signing out when idle can't take longer than signing out in any case.",
        "inactivityMinutes",
      );
    }
    return dependencies.authService.updateSessionPolicy(
      {
        inactivityMs,
        absoluteMs,
        expectedRevision: systemFormNumber(form, "expectedRevision"),
      },
      actor(context),
    );
  };
  /** The policy as the form shows it: minutes, and the revision a save must name. */
  const sessionPolicyView = (
    policy: ReturnType<typeof dependencies.authService.getSessionPolicy>,
  ) => ({
    resource: {
      inactivityMinutes: policy.inactivityMs / 60_000,
      absoluteMinutes: policy.absoluteMs / 60_000,
    },
    revision: policy.revision,
  });
  const sessionPolicySaved = "Sign-in times saved. Shorter times apply right away.";
  registerFormAction(
    dependencies,
    "/admin/system/session-policy",
    SYSTEM,
    (form, context) => {
      saveSessionPolicy(form, context);
    },
    {
      notice: sessionPolicySaved,
      autosave: {
        // The service checks the revision, so a stale one answers 409.
        handle: (body, context) => ({
          ...sessionPolicyView(
            saveSessionPolicy(autosaveFieldStrings(body, sessionPolicyFields), context),
          ),
          message: sessionPolicySaved,
        }),
        current: () => {
          const view = sessionPolicyView(dependencies.authService.getSessionPolicy());
          return { current: view.resource, revision: view.revision };
        },
        validationFields: validationFieldsFor(sessionPolicyFields),
      },
    },
  );
  // Nothing about this request is stored for a retry: a hash of it would give the PIN away. A retry
  // of a change that was made finds its session ended.
  dependencies.router.post("/api/admin/system/actions/pin", async (request, response) => {
    const context = await readAction(dependencies, request);
    const form = actionForm(context.input);
    systemFormFields(form, ["currentPin", "newPin", "confirmPin"]);
    if (!/^\d{4}$/u.test(form.newPin!)) invalidForm("Use exactly four digits, 0 to 9.", "newPin");
    if (form.newPin !== form.confirmPin) invalidForm("The new PINs must match.", "confirmPin");
    const { browserCookie } = await dependencies.authService.changePin(
      form.currentPin,
      form.newPin,
      actor(context),
      {
        address: clientAddress(request, dependencies.trustedProxies),
        browser: cookieValue(request, parseBrowserCookie),
        session: context.sessionToken,
      },
    );
    response.setHeader("set-cookie", [browserCookie, CLEAR_OLD_BROWSER_COOKIE]);
    sendJson(response, 200, { path: "/admin/login", notice: "PIN changed. Sign in again." });
  });
}

export function requireSystemService(
  dependencies: RequireSystemServiceDependencies,
): SystemService {
  if (dependencies.systemService === undefined) {
    throw new ApplicationError({
      category: "unavailable",
      code: "system.unavailable",
      clientMessage: "System administration is unavailable.",
    });
  }
  return dependencies.systemService;
}

export function systemFormFields(
  form: Readonly<Record<string, string>>,
  fields: readonly string[],
): void {
  if (Object.keys(form).some((key) => key !== "_csrf" && !fields.includes(key))) {
    invalidForm("The form contains an unsupported field.");
  }
  if (fields.some((field) => form[field] === undefined || form[field] === "")) {
    invalidForm("Complete all fields before saving.");
  }
}

export function systemFormNumber(form: Readonly<Record<string, string>>, field: string): number {
  const value = form[field];
  if (value === undefined || !/^(?:\d+(?:\.\d*)?|\.\d+)(?:[eE][+-]?\d+)?$/u.test(value)) {
    invalidForm("Enter a valid number.", field);
  }
  const parsed = Number(value);
  if (!Number.isFinite(parsed)) invalidForm("Enter a valid number.", field);
  return parsed;
}

export function systemDurationMinutes(
  form: Readonly<Record<string, string>>,
  field: string,
): number {
  const milliseconds = systemFormNumber(form, field) * 60_000;
  const rounded = Math.round(milliseconds);
  // Displayed integer milliseconds can acquire a few floating-point bits
  // when converted to minutes and back. Preserve that valid round trip while
  // rejecting durations that genuinely specify fractional milliseconds.
  const tolerance = Math.max(1, Math.abs(milliseconds)) * Number.EPSILON * 4;
  if (!Number.isSafeInteger(rounded) || Math.abs(milliseconds - rounded) > tolerance) {
    invalidForm("Use a whole number of minutes.", field);
  }
  return rounded;
}
