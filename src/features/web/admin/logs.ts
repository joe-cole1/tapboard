import type {
  ActivityView,
  RetentionView,
  SessionsView,
} from "../../../shared/web/admin-system.ts";
import { ApplicationError, isApplicationError } from "../../../shared/errors.ts";
import { registerAdminGet, autosaveFieldStrings, validationFieldsFor } from "./http.ts";
import { requestUrl, actor, type AdminContext } from "./context.ts";
import { adminTabs } from "./layout.ts";
import { sendAdminShell } from "./shell.ts";
import { registerFormAction, registerView, requireRevision, revisionOfValues } from "./views.ts";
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

/** The same error, about the field as the form names it. */
function namedAsInForm(error: unknown): unknown {
  if (!isApplicationError(error)) return error;
  const serviceField = String(error.details?.field ?? "").replace(/^telemetry\.(?=.)/u, "");
  const field = RETENTION_SERVICE_FIELDS[serviceField];
  if (field === undefined) return error;
  const { category, code, clientMessage, details } = error;
  return new ApplicationError({ category, code, clientMessage, details: { ...details, field } });
}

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

const LOGS = "/admin/logs";

function activityView(dependencies: RegisterSystemPagesDependencies, url: URL): ActivityView {
  const category = url.searchParams.get("category") ?? "";
  const cursor = url.searchParams.get("cursor");
  const activity = requireSystemService(dependencies).getActivityPage({
    ...(category === "" ? {} : { category }),
    ...(cursor === null ? {} : { cursor }),
  });
  const address = (next: string | null) => {
    const query = new URLSearchParams();
    if (category !== "") query.set("category", category);
    if (next !== null) query.set("cursor", next);
    return query.size === 0 ? LOGS : `${LOGS}?${query}`;
  };
  return {
    documentTitle: "Activity log",
    tabs: adminTabs("logs", LOGS),
    filter: filterForm({
      action: LOGS,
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
    items: presentActivityItems(activity.items, dependencies.displayService.getSettings()),
    olderHref: activity.nextCursor === null ? null : address(activity.nextCursor),
    latestHref: cursor === null ? null : address(null),
  };
}

function sessionsView(
  { authService, displayService }: RegisterSystemPagesDependencies,
  currentSessionId: string,
): SessionsView {
  const { timeZone } = displayService.getSettings();
  return {
    documentTitle: "Admin sessions · Activity log",
    tabs: adminTabs("logs", `${LOGS}/sessions`),
    sessions: authService.listActiveSessions({ currentSessionId }).map((session) => ({
      id: session.id,
      title: session.current ? "This session" : `Session ${session.id.slice(0, 8)}`,
      isCurrent: session.current,
      times: [
        { term: "Signed in", datetime: session.createdAt },
        { term: "Last used", datetime: session.lastUsedAt },
        { term: "Signs out if idle", datetime: session.expiresAt },
        { term: "Signs out by", datetime: session.absoluteExpiresAt },
      ].map((time) => ({ ...time, label: timestampLabel(time.datetime, timeZone) })),
    })),
  };
}

function retentionView(
  dependencies: Parameters<typeof requireSystemService>[0],
): Pick<RetentionView, "revision" | "values"> {
  const values = retentionFormValues(requireSystemService(dependencies).getRetentionSettings());
  return { revision: revisionOfValues(values), values };
}

/** The Activity log, Admin sessions and retention, as three tabs. */
export function registerLogsPages(dependencies: RegisterSystemPagesDependencies): void {
  for (const page of [LOGS, `${LOGS}/sessions`, `${LOGS}/retention`])
    registerAdminGet(dependencies, page, (_request, response) => {
      requireSystemService(dependencies);
      sendAdminShell(dependencies, response);
    });
  registerView(dependencies, "/api/admin/logs/views/activity", (_params, request) =>
    activityView(dependencies, requestUrl(request)),
  );
  registerView(dependencies, "/api/admin/logs/views/sessions", (_params, _request, sessionId) =>
    sessionsView(dependencies, sessionId),
  );
  registerView(dependencies, "/api/admin/logs/views/retention", (): RetentionView => ({
    documentTitle: "Retention · Activity log",
    tabs: adminTabs("logs", `${LOGS}/retention`),
    ...retentionView(dependencies),
  }));
}

export function registerLogsMutations(dependencies: RegisterSystemMutationsDependencies): void {
  registerFormAction(
    dependencies,
    "/admin/logs/sessions/:id/revoke",
    "/admin/logs/sessions",
    (form, context, params) => {
      systemFormFields(form, ["confirm"]);
      if (form.confirm !== "revoke") invalidForm("Confirm that you want to sign this session out.");
      dependencies.authService.revokeSessionById(params.id, actor(context));
      const notice = "Session signed out.";
      return params.id === context.session.id ? { path: "/admin/login", notice } : { notice };
    },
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
    try {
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
    } catch (error) {
      throw namedAsInForm(error);
    }
  };
  registerFormAction(
    dependencies,
    "/admin/logs/retention",
    "/admin/logs/retention",
    (form, context) => {
      saveRetention(form, context);
    },
    {
      notice: "Saved. Older records are deleted automatically, a few at a time.",
      validate: (form) => requireRevision(form, retentionView(dependencies).revision),
      autosave: {
        handle: (body, context) => {
          saveRetention(autosaveFieldStrings(body, RETENTION_FIELDS), context);
          const { values: resource, revision } = retentionView(dependencies);
          return { resource, revision };
        },
        current: () => {
          const { values: current, revision } = retentionView(dependencies);
          return { current, revision };
        },
        validationFields: validationFieldsFor(RETENTION_FIELDS),
      },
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
