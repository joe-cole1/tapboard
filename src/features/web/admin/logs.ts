import {
  registerAdminGet,
  registerAdminAction,
  autosaveFieldStrings,
  validationFieldsFor,
  type AutosaveValidationFields,
} from "./http.ts";
import { requestUrl, actor, type AdminContext } from "./context.ts";
import { adminTabs, renderAdmin } from "./layout.ts";
import { activitySentence } from "./activity-sentences.ts";
import { invalidForm } from "./forms.ts";
import { filterForm, timestampLabel } from "./presentation.ts";
import { measurementFromForm, measurementInput } from "./units.ts";
import { requireSystemService, systemFormFields, systemFormNumber } from "./system.ts";
import {
  ACTIVITY_CATEGORIES,
  type ActivityActorType,
  type ActivityCategory,
} from "../../activity/types.ts";
import type { SystemActivityItem, SystemRetentionSettings } from "../../system/types.ts";
import type {
  RegisterSystemPagesDependencies,
  RegisterSystemMutationsDependencies,
} from "../contracts.ts";

/** The Retention form's fields, every one required by each save. */
const RETENTION_FIELDS = [
  "activityDays",
  "rawSeconds",
  "receiptSeconds",
  "reconnectSeconds",
  "hourlyRollupDays",
  "dailyRollupDays",
  "outboxDays",
] as const;

/**
 * The form field a service validation error belongs to. The receipt check across raw
 * retention and the reconnect horizon is reported as "telemetry", and Receipts is the field
 * the page's note tells the operator to raise.
 */
const RETENTION_SERVICE_FIELDS: Readonly<Record<string, string>> = {
  "activity.retentionDays": "activityDays",
  rawRetentionSeconds: "rawSeconds",
  receiptRetentionSeconds: "receiptSeconds",
  reconnectHorizonSeconds: "reconnectSeconds",
  hourlyRollupRetentionDays: "hourlyRollupDays",
  dailyRollupRetentionDays: "dailyRollupDays",
  telemetry: "receiptSeconds",
  "outbox.retentionDays": "outboxDays",
};

const retentionValidationFields: AutosaveValidationFields = (error) => {
  const serviceField = String(error.details?.field ?? "").replace(/^telemetry\.(?=.)/u, "");
  const field = RETENTION_SERVICE_FIELDS[serviceField];
  return field === undefined
    ? validationFieldsFor(RETENTION_FIELDS)(error)
    : { [field]: error.clientMessage };
};

/** Retention settings by the form's field names, as the form shows them. */
function retentionFormValues(settings: SystemRetentionSettings): Record<string, number | string> {
  return {
    activityDays: settings.activity.retentionDays,
    rawSeconds: measurementInput("hours", settings.telemetry.rawRetentionSeconds, "us"),
    receiptSeconds: measurementInput("hours", settings.telemetry.receiptRetentionSeconds, "us"),
    reconnectSeconds: measurementInput("hours", settings.telemetry.reconnectHorizonSeconds, "us"),
    hourlyRollupDays: settings.telemetry.hourlyRollupRetentionDays,
    dailyRollupDays: settings.telemetry.dailyRollupRetentionDays,
    outboxDays: settings.outbox.retentionDays,
  };
}

/** Logs: the Activity log, Admin sessions and retention, as three tabs. */
export function registerLogsPages(dependencies: RegisterSystemPagesDependencies): void {
  registerAdminGet(dependencies, "/admin/logs", (request, response, context) => {
    const service = requireSystemService(dependencies);
    const url = requestUrl(request);
    const category = url.searchParams.get("category") ?? "";
    const activity = service.getActivityPage({
      ...(category === "" ? {} : { category }),
      ...(url.searchParams.has("cursor") ? { cursor: url.searchParams.get("cursor") } : {}),
    });
    const nextQuery = new URLSearchParams();
    if (category !== "") nextQuery.set("category", category);
    if (activity.nextCursor !== null) nextQuery.set("cursor", activity.nextCursor);
    renderAdmin(dependencies, response, request, context, "/admin/logs", "Logs", "/admin/logs", {
      tabs: adminTabs("logs", "/admin/logs"),
      filter: filterForm({
        action: "/admin/logs",
        label: "Filter the Activity log",
        selects: [
          {
            name: "category",
            label: "Show",
            value: category,
            defaultValue: "",
            options: [
              { value: "", label: "Everything" },
              ...ACTIVITY_CATEGORIES.map((value) => ({
                value,
                label: ACTIVITY_CATEGORY_LABELS[value],
              })),
            ],
          },
        ],
      }),
      activity: {
        ...activity,
        category,
        hasCursor: url.searchParams.has("cursor"),
        items: presentActivityItems(activity.items, dependencies.displayService.getSettings()),
        nextHref: activity.nextCursor === null ? null : `/admin/logs?${nextQuery}`,
      },
    });
  });

  registerAdminGet(dependencies, "/admin/logs/sessions", (request, response, context) => {
    const { timeZone } = dependencies.displayService.getSettings();
    renderAdmin(
      dependencies,
      response,
      request,
      context,
      "/admin/logs-sessions",
      "Admin sessions",
      "/admin/logs/sessions",
      {
        tabs: adminTabs("logs", "/admin/logs/sessions"),
        sessions: dependencies.authService
          .listActiveSessions({ currentSessionId: context.session.id })
          .map((session) => ({
            ...session,
            title: session.current ? "This session" : `Session ${session.id.slice(0, 8)}`,
            times: [
              { term: "Signed in", datetime: session.createdAt },
              { term: "Last used", datetime: session.lastUsedAt },
              { term: "Signs out if idle", datetime: session.expiresAt },
              { term: "Signs out by", datetime: session.absoluteExpiresAt },
            ].map((time) => ({ ...time, label: timestampLabel(time.datetime, timeZone) })),
          })),
      },
    );
  });

  registerAdminGet(dependencies, "/admin/logs/retention", (request, response, context) => {
    renderAdmin(
      dependencies,
      response,
      request,
      context,
      "/admin/logs-retention",
      "Retention",
      "/admin/logs/retention",
      {
        tabs: adminTabs("logs", "/admin/logs/retention"),
        retention: retentionFormValues(requireSystemService(dependencies).getRetentionSettings()),
      },
    );
  });
}

export function registerLogsMutations(dependencies: RegisterSystemMutationsDependencies): void {
  registerAdminAction(
    dependencies,
    "/admin/logs/sessions/:id/revoke",
    "/admin/logs/sessions",
    (form, context, params) => {
      systemFormFields(form, ["confirm"]);
      if (form.confirm !== "revoke") invalidForm("Confirm that you want to sign this session out.");
      dependencies.authService.revokeSessionById(params.id, actor(context));
      return params.id === context.session.id ? "/admin/login" : "/admin/logs/sessions";
    },
    "Session signed out.",
  );
  const saveRetention = (form: Readonly<Record<string, string>>, context: AdminContext) => {
    systemFormFields(form, RETENTION_FIELDS);
    const current = requireSystemService(dependencies).getRetentionSettings().telemetry;
    const seconds = (
      field: "rawSeconds" | "receiptSeconds" | "reconnectSeconds",
      stored: number,
    ): number => {
      systemFormNumber(form, field);
      return measurementFromForm("hours", form[field]!, "us", stored);
    };
    const rawSeconds = seconds("rawSeconds", current.rawRetentionSeconds);
    const receiptSeconds = seconds("receiptSeconds", current.receiptRetentionSeconds);
    const reconnectSeconds = seconds("reconnectSeconds", current.reconnectHorizonSeconds);
    // The service checks this too, with a generic message; here it names the field and the rule.
    if (receiptSeconds < rawSeconds || receiptSeconds < reconnectSeconds) {
      invalidForm(
        "Keep duplicate checks at least as long as individual readings and late readings.",
        "receiptSeconds",
      );
    }
    return requireSystemService(dependencies).updateRetentionSettings(
      {
        activity: { retentionDays: systemFormNumber(form, "activityDays") },
        telemetry: {
          rawRetentionSeconds: rawSeconds,
          receiptRetentionSeconds: receiptSeconds,
          reconnectHorizonSeconds: reconnectSeconds,
          hourlyRollupRetentionDays: systemFormNumber(form, "hourlyRollupDays"),
          dailyRollupRetentionDays: systemFormNumber(form, "dailyRollupDays"),
        },
        outbox: { retentionDays: systemFormNumber(form, "outboxDays") },
      },
      { sessionId: context.session.id },
    );
  };
  registerAdminAction(
    dependencies,
    "/admin/logs/retention",
    "/admin/logs/retention",
    (form, context) => {
      saveRetention(form, context);
    },
    "Saved. Older records are deleted automatically, a few at a time.",
    {},
    {
      // Retention keeps no single revision, so the whole form saves as the form post does.
      handle: (body, context) => ({
        resource: retentionFormValues(
          saveRetention(autosaveFieldStrings(body, RETENTION_FIELDS), context),
        ),
      }),
      current: () => ({
        current: retentionFormValues(requireSystemService(dependencies).getRetentionSettings()),
      }),
      validationFields: retentionValidationFields,
    },
  );
}

const ACTIVITY_CATEGORY_LABELS: Readonly<Record<ActivityCategory, string>> = {
  security: "Sign-in",
  admin: "Settings",
  domain: "Taps, Kegs and beverages",
  integration: "Connections",
  outbox: "Delivery queue",
  system: "Command line",
};

const ACTIVITY_ACTOR_LABELS: Readonly<Record<ActivityActorType, string>> = {
  admin: "Admin",
  operator: "Command line",
  system: "Tapboard",
  machine: "Device",
};

/** Activity log rows: one sentence each, linked to the record while it exists. */
export function presentActivityItems(
  items: readonly SystemActivityItem[],
  display: { readonly timeZone: string; readonly unitSystem: string },
) {
  return items.map((item) => ({
    occurredAt: item.occurredAt,
    occurredAtLabel: timestampLabel(item.occurredAt, display.timeZone),
    sentence: activitySentence(item, display.unitSystem),
    actorLabel: ACTIVITY_ACTOR_LABELS[item.actorType],
    href: item.facts.exists ? activityEntityHref(item.entityType, item.entityId) : null,
  }));
}

export function activityEntityHref(
  entityType: string | null,
  entityId: string | null,
): string | null {
  if (entityType === null || entityId === null) return null;
  const paths: Readonly<Record<string, string>> = {
    beverage: "/admin/beverages",
    keg: "/admin/kegs",
    fill: "/admin/fills",
    tap: "/admin/taps",
    equipment: "/admin/equipment",
  };
  const path = paths[entityType];
  return path === undefined ? null : `${path}/${encodeURIComponent(entityId)}`;
}
