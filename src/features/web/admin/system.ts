import { wholePoint } from "../../../shared/judging/scoring.ts";
import { connectionsBadge } from "./connection-presentation.ts";
import { CURRENT_SCHEMA_VERSION } from "../../../infrastructure/database/migrations.ts";
import { clientAddress } from "../../../infrastructure/http/security/client-address.ts";
import { ApplicationError } from "../../../shared/errors.ts";
import { APPLICATION_VERSION } from "../../../infrastructure/version.ts";
import type { SystemService } from "../../system/index.ts";
import {
  registerAdminGet,
  registerAdminAction,
  autosaveFieldStrings,
  validationFieldsFor,
} from "./http.ts";
import { actor, type AdminContext } from "./context.ts";
import { renderAdmin } from "./layout.ts";
import { invalidForm } from "./forms.ts";
import { timestampLabel } from "./presentation.ts";
import {
  formUnitSystem,
  measurementFromForm,
  measurementInput,
  unitLabel,
  unitSystemOf,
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

export function registerSystemPages(dependencies: RegisterSystemPagesDependencies): void {
  registerAdminGet(dependencies, "/admin/system", (request, response, context) => {
    const service = requireSystemService(dependencies);
    const diagnostics = service.getDiagnostics();
    const ready = dependencies.isReady?.() ?? true;
    const display = dependencies.displayService.getSettings();
    const { timeZone } = display;
    const unitSystem = unitSystemOf(display);
    const calculation = service.getCalculationSettings();
    renderAdmin(
      dependencies,
      response,
      request,
      context,
      "/admin/system",
      "System",
      "/admin/system",
      {
        system: {
          version: APPLICATION_VERSION,
          ready,
          badge: ready
            ? { label: "Ready", tone: "healthy" }
            : { label: "Unavailable", tone: "degraded" },
          schemaVersion: CURRENT_SCHEMA_VERSION,
          liveClients: dependencies.liveUpdates.stats(),
          connectivity: connectionsBadge(
            dependencies.dashboardService.getHeader().connectivity,
            dependencies.connectionService.list(),
          ).label,
          diagnostics,
          retention: {
            outcome:
              diagnostics.retention.lastOutcome === "completed"
                ? "Finished"
                : diagnostics.retention.lastOutcome === "failed"
                  ? "Failed. Tapboard will try again."
                  : "Not yet",
            checked:
              diagnostics.retention.lastRunAt === null
                ? null
                : {
                    datetime: diagnostics.retention.lastRunAt,
                    label: timestampLabel(diagnostics.retention.lastRunAt, timeZone),
                  },
          },
          calculation: {
            fallbackFg: calculation.fallbackFg,
            servingSize: measurementInput("pourVolume", calculation.servingSizeMl, unitSystem),
            servingUnit: unitLabel("pourVolume", unitSystem),
            units: unitSystem,
          },
          tasting: dependencies.tastingService.guidanceDefaults(),
          guestRetentionDays: dependencies.partyJudgingService.defaults(),
          display,
          timeZoneGroups: timeZoneGroups(timeZone),
          sessionPolicy: dependencies.authService.getSessionPolicy(),
          browserAddress: clientAddress(request, dependencies.trustedProxies),
        },
      },
    );
  });
}

export function registerSystemMutations(dependencies: RegisterSystemMutationsDependencies): void {
  const calculationFields = ["fallbackFg", "servingSizeMl", "units"] as const;
  const saveCalculation = (form: Readonly<Record<string, string>>, context: AdminContext) => {
    systemFormFields(form, calculationFields);
    const service = requireSystemService(dependencies);
    const units = formUnitSystem(form);
    systemFormNumber(form, "servingSizeMl");
    const saved = service.updateCalculationSettings(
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
    return {
      fallbackFg: saved.fallbackFg,
      servingSizeMl: measurementInput("pourVolume", saved.servingSizeMl, units),
    };
  };
  registerAdminAction(
    dependencies,
    "/admin/system/calculation",
    "/admin/system",
    (form, context) => {
      saveCalculation(form, context);
    },
    "Default values saved.",
    {},
    {
      // These settings keep no revision, so the whole form saves as the form post does.
      handle: (body, context) => ({
        resource: saveCalculation(autosaveFieldStrings(body, calculationFields), context),
      }),
      current: () => ({ current: requireSystemService(dependencies).getCalculationSettings() }),
      validationFields: validationFieldsFor(calculationFields),
    },
  );
  const tastingFields = ["recipe", "style"] as const;
  const saveTastingDefaults = (form: Readonly<Record<string, string>>) => {
    systemFormFields(
      form,
      tastingFields.filter((field) => form[field] !== undefined),
    );
    for (const field of tastingFields) {
      if (form[field] !== undefined && form[field] !== "1" && form[field] !== "false") {
        invalidForm("Invalid default.", field);
      }
    }
    const saved = {
      showRecipe: form.recipe === "1",
      showStyle: form.style === "1",
    };
    dependencies.tastingService.updateGuidanceDefaults(saved);
    return { recipe: saved.showRecipe, style: saved.showStyle };
  };
  const tastingSaved = "Tasting defaults saved.";
  registerAdminAction(
    dependencies,
    "/admin/system/tasting",
    "/admin/system",
    (form) => {
      saveTastingDefaults(form);
    },
    tastingSaved,
    {},
    {
      // These settings keep no revision, so the whole form saves as the form post does.
      handle: (body) => ({
        resource: saveTastingDefaults(autosaveFieldStrings(body, tastingFields)),
        message: tastingSaved,
      }),
      current: () => {
        const current = dependencies.tastingService.guidanceDefaults();
        return { current: { recipe: current.showRecipe, style: current.showStyle } };
      },
      validationFields: validationFieldsFor(tastingFields),
    },
  );
  registerAdminAction(
    dependencies,
    "/admin/system/guest-retention",
    "/admin/system",
    (form) => {
      systemFormFields(form, ["days"]);
      const days = form.days ? wholePoint(form.days, 36500, "days") : null;
      if (days === 0) invalidForm("Enter a positive number of days or leave it empty.", "days");
      dependencies.partyJudgingService.setDefaults(days);
    },
    "Guest access default saved.",
  );
  const sessionPolicyFields = ["inactivityMinutes", "absoluteMinutes", "expectedRevision"] as const;
  const saveSessionPolicy = (form: Readonly<Record<string, string>>, context: AdminContext) => {
    systemFormFields(form, sessionPolicyFields);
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
  registerAdminAction(
    dependencies,
    "/admin/system/session-policy",
    "/admin/system",
    (form, context) => {
      saveSessionPolicy(form, context);
    },
    sessionPolicySaved,
    {},
    {
      // The service checks expectedRevision, so a stale one answers 409.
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
  );
  registerAdminAction(dependencies, "/admin/system/pin", "/admin/system", async (form, context) => {
    systemFormFields(form, ["currentPin", "newPin", "confirmPin"]);
    if (form.newPin !== form.confirmPin) invalidForm("The new PINs must match.");
    if (!/^\d{4}$/u.test(form.newPin ?? "")) invalidForm("Use exactly four digits, 0 to 9.");
    const { browserCookie } = await dependencies.authService.changePin(
      form.currentPin,
      form.newPin,
      actor(context),
    );
    return {
      path: "/admin/login",
      notice: "PIN changed. Sign in again.",
      cookie: browserCookie,
    };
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
