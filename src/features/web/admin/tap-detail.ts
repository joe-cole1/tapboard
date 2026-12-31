import { calendarDate } from "../../../shared/time-zone.ts";
import type { IncomingMessage, ServerResponse } from "node:http";
import { reportFailure } from "../../../infrastructure/diagnostics.ts";
import { tapDeletionConfirmationLabel, type TapService } from "../../taps/service.ts";
import type { AdminTapView } from "../../taps/types.ts";
import { DETECTOR_CONFIG_FIELDS } from "../../../shared/telemetry/detector-config.ts";
import { HEALTH_CHECK_IDS } from "../../health/types.ts";
import { type AdminContext, requestUrl } from "./context.ts";
import {
  safeDashboardTap,
  safeMysteryPreview,
  tapHealth,
  tapStatusBadge,
} from "./tap-presentation.ts";
import { TAP_CARD_DISPLAY_FIELDS } from "./presentation-overrides.ts";
import {
  configFieldLabel,
  configInput,
  configValueText,
  DETECTOR_FIELD_PRESENTATION,
  DETECTOR_GROUPS,
  healthCheckPresentation,
  humanizeAdminIdentifier,
  scaleDetectionPresentation,
} from "./detector-presentation.ts";
import {
  HEALTH_SECTION_PRESENTATION,
  healthReasonLabel,
  type AdminConfigFieldPresentation,
} from "./health-presentation.ts";
import { tapDeletionBlockers, tapRetireBlockers } from "./blockers.ts";
import { renderAdmin } from "./layout.ts";
import { serveTapShell } from "./tap-views.ts";
import { tagAddress } from "./tag-address.ts";
import { SENSOR_FIELDS, sensorJobs } from "./tap-sensors.ts";
import { presentActivityItems } from "./logs.ts";
import { timestampLabel, type PageHeader } from "./presentation.ts";
import { measurementInput, unitLabel, unitSystemOf, type UnitSystem } from "./units.ts";
import type { RenderTapDetailDependencies } from "../contracts.ts";

/** The Tap page's tabs, in order; the first is the Tap's own URL. */
export const TAP_TABS = [
  { id: "card", label: "Public card", path: "" },
  { id: "identity", label: "Identity", path: "/identity" },
  { id: "sensors", label: "Sensors", path: "/sensors" },
  { id: "maintenance", label: "Maintenance", path: "/maintenance" },
  { id: "history", label: "History", path: "/history" },
] as const;

export type TapTab = (typeof TAP_TABS)[number]["id"];

/** The URL of one tab of a Tap's page. */
export function tapPagePath(tapId: string, tab: TapTab): string {
  const path = TAP_TABS.find((item) => item.id === tab)!.path;
  return `/admin/taps/${encodeURIComponent(tapId)}${path}`;
}

const END_REASON_LABELS: Readonly<Record<string, string>> = {
  unassigned: "Taken off tap",
  moved: "Moved to another Tap",
  fill_ended: "Kicked",
};

type Report = (operation: string, error: unknown) => void;

export function renderTapDetail(
  dependencies: RenderTapDetailDependencies,
  request: IncomingMessage,
  response: ServerResponse,
  context: AdminContext,
  params: Readonly<Record<string, string>>,
  tab: TapTab,
) {
  if (dependencies.publicShell !== undefined && !dependencies.legacyTapPages) {
    dependencies.tapService.getTap(params.id ?? "");
    serveTapShell(dependencies, response);
    return;
  }
  const page = tapDetailView(dependencies, request, params.id ?? "", tab);
  renderAdmin(
    dependencies,
    response,
    request,
    context,
    "/admin/tap-detail",
    tab === "card" ? page.header.title : TAP_TABS.find((item) => item.id === tab)!.label,
    "/admin/taps",
    page,
  );
}

export function tapDetailView(
  dependencies: RenderTapDetailDependencies,
  request: IncomingMessage,
  id: string,
  tab: TapTab,
) {
  const tap = dependencies.tapService.getTap(id);
  const report: Report = (operation, error) =>
    reportFailure(error, {
      operation,
      ...(dependencies.logger ? { logger: dependencies.logger } : {}),
    });
  const tapTitle = `Tap ${tap.tapNumber}${tap.name ? ` — ${tap.name}` : ""}`;
  const current = TAP_TABS.find((item) => item.id === tab)!;
  const { timeZone } = dependencies.displayService.getSettings();
  const tabData =
    tab === "card"
      ? cardTab(dependencies, tap, report)
      : tab === "identity"
        ? identityTab(dependencies, tap, report)
        : tab === "sensors"
          ? sensorsTab(dependencies, tap, report)
          : tab === "maintenance"
            ? maintenanceTab(dependencies, tap, report)
            : historyTab(dependencies, tap, request, report);

  return {
    tab,
    documentTitle: `Tap ${tap.tapNumber} · ${current.label}`,
    header: tapPageHeader(tap),
    taste: tap.activeAssignment
      ? {
          href:
            "/admin/beverages/" + tap.activeAssignment.beverageId + "/taste?tap=" + tap.tapNumber,
          label: tap.activeAssignment.beverageType === "beer" ? "Taste this beer" : "Taste this",
        }
      : null,
    tabs: {
      label: tapTitle,
      items: TAP_TABS.map((item) => ({
        label: item.label,
        href: tapPagePath(tap.id, item.id),
        current: item.id === tab,
      })),
    },
    ...(tab === "card"
      ? {}
      : { breadcrumbParents: [{ label: tapTitle, href: tapPagePath(tap.id, "card") }] }),
    tap: {
      identity: {
        id: tap.id,
        tapNumber: tap.tapNumber,
        name: tap.name,
        createdAt: tap.createdAt,
        levelPaused: tap.levelPausedAt !== null,
        tagAddress: tagAddress(dependencies.canonicalOrigin, "tap", tap.tapNumber),
        updatedAt: tap.updatedAt,
        updatedAtLabel: timestampLabel(tap.updatedAt, timeZone),
        confirmationLabel: tapDeletionConfirmationLabel(tap),
      },
      lifecycle: {
        enabled: tap.enabled,
        isRetired: tap.isRetired,
        firstUsedAt: tap.firstUsedAt,
        firstUsedAtLabel: timestampLabel(tap.firstUsedAt, timeZone),
        retiredAt: tap.retiredAt,
      },
      ...tabData,
    },
    includeDashboardStyles: tab === "card",
  };
}

/** What a Mystery Tap can reveal to guests, in the order the switches show. */
const MYSTERY_REVEALS = [
  ["revealBeverageType", "Beverage type"],
  ["revealStyle", "Style"],
  ["revealAbv", "ABV"],
  ["revealIbu", "IBU"],
  ["revealOg", "OG"],
  ["revealFg", "FG"],
  ["revealSrm", "SRM"],
  ["revealDescription", "Description"],
  ["revealRecipe", "Recipe"],
  ["revealSensory", "Sensory profile"],
  ["revealHistory", "Fill history"],
] as const;

/** The Assignment heading links to the Filled Keg on the Tap. */
function assignmentActions(assignment: { readonly fillId: string } | null | undefined) {
  return assignment
    ? [{ label: "Open Filled Keg", href: `/admin/keg-room/fills/${assignment.fillId}` }]
    : [];
}

function tapPageHeader(tap: AdminTapView): PageHeader {
  return {
    title: `Tap ${tap.tapNumber}${tap.name ? ` — ${tap.name}` : ""}`,
    badge: tapStatusBadge(tap),
  };
}

/** Public card: the preview, the metric switches and Mystery Tap. */
function cardTab(dependencies: RenderTapDetailDependencies, tap: AdminTapView, report: Report) {
  const assignment = tap.activeAssignment ?? null;
  const publicCard = safeDashboardTap(dependencies.dashboardService, tap.id, dependencies.logger);
  let mystery: ReturnType<TapService["getAssignmentMystery"]> | null = null;
  let mysteryLookupFailed = false;
  try {
    if (assignment !== null) mystery = dependencies.tapService.getAssignmentMystery(tap.id);
  } catch (error) {
    report("admin.tap.mystery", error);
    mystery = null;
    mysteryLookupFailed = assignment !== null;
  }
  // One switch per public-card metric: its effective state, and whether this Tap overrides
  // the Display default (then a reset button clears the override).
  let cardMetrics: readonly {
    readonly field: string;
    readonly label: string;
    readonly shown: boolean;
    readonly overridden: boolean;
    /** What Display shows by default, so a reset can redraw the switch without a reload. */
    readonly displayDefault: boolean;
  }[] = [];
  try {
    const effective = dependencies.displayService.getEffectiveTapCardSettings(tap.id);
    const defaults = dependencies.displayService.getTapCardSettings();
    cardMetrics = TAP_CARD_DISPLAY_FIELDS.map(([field, label]) => ({
      field,
      label,
      shown: effective.settings[field],
      overridden: typeof effective.override?.[field] === "boolean",
      displayDefault: defaults[field],
    }));
  } catch (error) {
    report("admin.tap.tap_card", error);
  }
  let displayDefaults: ReturnType<typeof dependencies.dashboardService.getDisplayDefaults> | null =
    null;
  try {
    displayDefaults = dependencies.dashboardService.getDisplayDefaults();
  } catch (error) {
    report("admin.tap.display_defaults", error);
    // Keep the deterministic preview fallback for small service doubles.
  }
  return {
    assignment: {
      active: assignment,
      mystery,
      actions: assignmentActions(assignment),
      revealSwitches: MYSTERY_REVEALS.map(([name, label]) => ({
        name,
        label,
        checked: mystery?.[name] === true,
      })),
    },
    cardMetrics,
    publicPreview: mysteryLookupFailed
      ? null
      : safeMysteryPreview(publicCard, mystery?.enabled === true),
    displayDefaults,
  };
}

/** The units a Tap details form asks for: the system it posts back, and each field's unit. */
export function tapFormUnits(system: UnitSystem) {
  return {
    system,
    pressure: unitLabel("pressure", system),
    lineLength: unitLabel("lineLength", system),
    lineDiameter: unitLabel("lineDiameter", system),
  };
}

/** Identity: details, the Filled Keg on tap, retiring and deleting. */
function identityTab(dependencies: RenderTapDetailDependencies, tap: AdminTapView, report: Report) {
  const display = dependencies.displayService.getSettings();
  const { timeZone } = display;
  const unitSystem = unitSystemOf(display);
  const assignment = tap.activeAssignment ?? null;
  let assignableFills: readonly { id: string; label: string }[] = [];
  try {
    const fillsById = new Map<
      string,
      ReturnType<typeof dependencies.fillService.listFills>[number]
    >();
    for (const fill of [
      ...dependencies.fillService.listFills({ state: "available" }),
      ...dependencies.fillService.listFills({ state: "on_deck" }),
    ]) {
      if (!fillsById.has(fill.id)) fillsById.set(fill.id, fill);
    }
    assignableFills = [...fillsById.values()]
      .sort((left, right) => {
        const stateOrder = (state: string): number => (state === "available" ? 0 : 1);
        const stateDifference = stateOrder(left.state) - stateOrder(right.state);
        if (stateDifference !== 0) return stateDifference;
        const leftQueueOrder = left.onDeckOrder ?? Number.MAX_SAFE_INTEGER;
        const rightQueueOrder = right.onDeckOrder ?? Number.MAX_SAFE_INTEGER;
        if (leftQueueOrder !== rightQueueOrder) return leftQueueOrder - rightQueueOrder;
        const dateDifference = left.fillDate.localeCompare(right.fillDate);
        return dateDifference !== 0 ? dateDifference : left.id.localeCompare(right.id);
      })
      .slice(0, 200)
      .map((fill) => ({
        id: fill.id,
        beverageName: fill.beverageName,
        kegNumber: fill.kegNumber,
        kegLabel: fill.kegLabel,
        label: `${fill.beverageName} — Keg ${fill.kegNumber}${fill.kegLabel ? ` — ${fill.kegLabel}` : ""}${dependencies.tapService.getFillMystery(fill.id).enabled ? " (mystery)" : ""}`,
      }));
  } catch (error) {
    report("admin.tap.assignable_fills", error);
    assignableFills = [];
  }
  const moveTargets = dependencies.tapService
    .listTaps()
    .filter((candidate) => candidate.id !== tap.id && !candidate.isRetired)
    .slice(0, 200)
    .map((candidate) => ({
      id: candidate.id,
      tapNumber: candidate.tapNumber,
      name: candidate.name,
    }));
  const tapLabel = `Tap ${tap.tapNumber}`;
  let deletionImpact: ReturnType<TapService["getTapDeletionImpact"]> | null = null;
  try {
    deletionImpact = dependencies.tapService.getTapDeletionImpact(tap.id);
  } catch (error) {
    report("admin.tap.deletion_impact", error);
    deletionImpact = null;
  }
  return {
    configuration: {
      gasType: tap.gasType,
      servingPressure: measurementInput("pressure", tap.servingPressureKpa, unitSystem),
      lineLength: measurementInput("lineLength", tap.lineLengthMm, unitSystem),
      lineDiameter: measurementInput("lineDiameter", tap.lineDiameterMm, unitSystem),
      units: tapFormUnits(unitSystem),
      notes: tap.notes,
    },
    assignment: {
      active:
        assignment === null
          ? null
          : { ...assignment, assignedAtLabel: timestampLabel(assignment.assignedAt, timeZone) },
      actions: assignmentActions(assignment),
    },
    assignableFills,
    moveTargets,
    deletionImpact,
    blockers: {
      retire: tapRetireBlockers(tapLabel, assignment !== null, "#assignment"),
      delete:
        deletionImpact === null
          ? []
          : tapDeletionBlockers(tapLabel, deletionImpact, {
              assignment: "#assignment",
              lifecycle: "#lifecycle",
              history: tapPagePath(tap.id, "history"),
            }),
    },
  };
}

/** Sensors: telemetry authority, then the pour detector and health rules. */
function sensorsTab(dependencies: RenderTapDetailDependencies, tap: AdminTapView, report: Report) {
  const id = tap.id;
  const allTelemetrySources = dependencies.telemetryService.listSources();
  const sourceNames = new Map(allTelemetrySources.map((source) => [source.id, source.name]));

  let levelSourceId = "";
  let conditionSourceId = "";
  let flowSourceId = "";
  let authoritySummary = "No sensors chosen";
  let jobs: ReturnType<typeof sensorJobs> = [];
  try {
    jobs = sensorJobs(dependencies, id);
    const authority = dependencies.telemetryService.getTapAuthority(id);
    levelSourceId = authority.level?.sourceId ?? "";
    conditionSourceId = authority.condition?.sourceId ?? "";
    flowSourceId = authority.flow?.sourceId ?? "";
    const name = (sourceId: string) =>
      sourceId === "" ? "none" : (sourceNames.get(sourceId) ?? "unknown source");
    // Roles that share a source read as one entry, e.g. "Level and condition: Scale · Flow: none".
    const roles: Map<string, string[]> = new Map();
    for (const [role, sourceId] of [
      ["level", levelSourceId],
      ["condition", conditionSourceId],
      ["flow", flowSourceId],
    ] as const) {
      roles.set(sourceId, [...(roles.get(sourceId) ?? []), role]);
    }
    if (levelSourceId !== "" || conditionSourceId !== "" || flowSourceId !== "") {
      authoritySummary = [...roles]
        .map(([sourceId, names]) => {
          const label =
            names.length === 1
              ? names[0]!
              : `${names.slice(0, -1).join(", ")} and ${names.at(-1)!}`;
          return `${label[0]!.toUpperCase()}${label.slice(1)}: ${name(sourceId)}`;
        })
        .join(" · ");
    }
  } catch (error) {
    report("admin.tap.authority", error);
    authoritySummary = "Unavailable";
  }

  let pressureLabel = "No reading";
  let unitSystem: UnitSystem = "us";
  let timeZone = "UTC";
  try {
    const display = dependencies.displayService.getSettings();
    unitSystem = unitSystemOf(display);
    timeZone = display.timeZone;
  } catch (error) {
    // The reading is still worth showing; US units and UTC are the defaults.
    report("admin.tap.unit_system", error);
  }
  try {
    const pressure = dependencies.telemetryService.getCurrentTapReading(id, "pressure");
    if (pressure !== null) {
      const shown = Number(measurementInput("pressure", pressure.value, unitSystem)).toFixed(1);
      const value = `${shown} ${unitLabel("pressure", unitSystem)}`;
      pressureLabel = `${value}, measured ${timestampLabel(
        new Date(pressure.measuredAtMs).toISOString(),
        timeZone,
      )}`;
    }
  } catch (error) {
    report("admin.tap.pressure", error);
    pressureLabel = "Unavailable";
  }

  let detectorFields: readonly {
    name: string;
    group: string;
    label: string;
    help: string;
    override: ReturnType<typeof configInput>;
    placeholder: string;
  }[] = [];
  let scale: ReturnType<typeof scaleDetectionPresentation> | null = null;
  try {
    const detection = dependencies.detectorService.scaleDetection(id);
    const detectorOverride = dependencies.detectorService.getTapOverride(id)?.override ?? {};
    detectorFields = DETECTOR_CONFIG_FIELDS.map((name) => {
      const field: AdminConfigFieldPresentation & { readonly group: string } =
        DETECTOR_FIELD_PRESENTATION[name];
      return {
        name,
        group: field.group,
        label: configFieldLabel(field, unitSystem),
        help: field.help,
        override: configInput(detectorOverride[name], field, unitSystem),
        placeholder: `${detection.typedFields.has(name) ? "Default" : "Automatic"}: ${configValueText(detection.config[name], field, unitSystem)}`,
      };
    });
    // With a flow source the meter records the pours, so the scale's limits do not matter.
    if (levelSourceId !== "" && flowSourceId === "")
      scale = scaleDetectionPresentation(detection, unitSystem);
  } catch (error) {
    report("admin.tap.detector_config", error);
    detectorFields = [];
  }

  let healthConfig: {
    readonly effective: Record<string, unknown>;
    readonly override: Record<string, unknown> | null;
  } | null = null;
  try {
    const value = dependencies.healthService.getEffectiveConfig(id) as unknown as {
      readonly effective: Record<string, unknown>;
      readonly override?: Record<string, unknown> | null;
    };
    healthConfig = { effective: value.effective, override: value.override ?? null };
  } catch (error) {
    report("admin.tap.health_config", error);
    healthConfig = null;
  }
  let warnings: readonly { id: string; label: string; reason: string }[] = [];
  try {
    warnings = dependencies.healthService
      .getAdminDetail(id)
      .openIncidents.filter((incident) => incident.acknowledgedAtMs === null)
      .map((incident) => ({
        id: incident.id,
        label: healthCheckPresentation(incident.checkId).title,
        reason: healthReasonLabel(incident.openReason) ?? "Needs attention",
      }));
  } catch (error) {
    report("admin.tap.health_incidents", error);
  }
  const healthOverview = tapHealth(dependencies.healthService, tap, dependencies.logger);
  const healthSections =
    healthConfig === null
      ? []
      : HEALTH_CHECK_IDS.map((checkId) => {
          const presentation = HEALTH_SECTION_PRESENTATION[checkId];
          const effective = healthConfig?.effective[checkId];
          const effectiveFields =
            effective !== null && typeof effective === "object"
              ? Object.entries(effective as Record<string, unknown>)
              : [];
          const rawOverride = healthConfig?.override?.[checkId];
          const overrideFields =
            rawOverride !== null && typeof rawOverride === "object"
              ? new Map(Object.entries(rawOverride as Record<string, unknown>))
              : new Map<string, unknown>();
          return {
            id: checkId,
            title: presentation.title,
            description: presentation.description,
            fields: effectiveFields.map(([name, value]) => {
              const field = presentation.fields[name] ?? { label: "Setting", help: "" };
              return {
                name,
                label: configFieldLabel(field, unitSystem),
                help: field.help,
                effective: value,
                override: configInput(overrideFields.get(name), field, unitSystem),
                effectiveLabel: configValueText(value, field, unitSystem),
              };
            }),
          };
        });

  const detectorGroups = DETECTOR_GROUPS.map((group) => ({
    ...group,
    fields: detectorFields.filter((field) => field.group === group.id),
  })).filter((group) => group.fields.length > 0);

  return {
    unitSystem,
    telemetry: {
      authoritySummary,
      pressureLabel,
      jobs,
      autosaveFields: SENSOR_FIELDS.join(","),
    },
    detector: {
      scale,
      groups: detectorGroups,
      autosaveFields: [
        "units",
        ...detectorFields.map((field) => `detector.${String(field.name)}`),
      ].join(","),
    },
    health: {
      overview: healthOverview,
      warnings,
      sections: healthSections,
      autosaveFields: [
        "units",
        ...healthSections.flatMap((section) =>
          section.fields.map((field) => `health.${section.id}.${field.name}`),
        ),
      ].join(","),
    },
  };
}

/** Maintenance: the line records and the form to add one. */
function maintenanceTab(
  dependencies: RenderTapDetailDependencies,
  tap: AdminTapView,
  report: Report,
) {
  const { timeZone } = dependencies.displayService.getSettings();
  let records: readonly { typeLabel: string; performedAt: string; performedAtLabel: string }[] = [];
  try {
    records = dependencies.healthService
      .getAdminMaintenancePage(tap.id, { limit: 25 })
      .records.map((record) => {
        const performedAt = new Date(record.performedAtMs).toISOString();
        return {
          typeLabel: humanizeAdminIdentifier(record.maintenanceType),
          performedAt,
          performedAtLabel: timestampLabel(performedAt, timeZone),
        };
      });
  } catch (error) {
    report("admin.tap.maintenance", error);
    records = [];
  }
  return { maintenance: { records, today: calendarDate(new Date(), timeZone) } };
}

/** History: the Fills this Tap served, then its Activity log entries. */
function historyTab(
  dependencies: RenderTapDetailDependencies,
  tap: AdminTapView,
  request: IncomingMessage,
  report: Report,
) {
  const display = dependencies.displayService.getSettings();
  const { timeZone } = display;
  let fills: readonly (ReturnType<TapService["listFillHistory"]>[number] & {
    assignedAtLabel: string;
    endedAtLabel: string | null;
    endLabel: string;
  })[] = [];
  try {
    fills = dependencies.tapService.listFillHistory(tap.id).map((entry) => ({
      ...entry,
      assignedAtLabel: timestampLabel(entry.assignedAt, timeZone),
      endedAtLabel: entry.endedAt === null ? null : timestampLabel(entry.endedAt, timeZone),
      endLabel:
        entry.endedAt === null
          ? "On tap now"
          : (END_REASON_LABELS[entry.endReason ?? ""] ?? "Ended"),
    }));
  } catch (error) {
    report("admin.tap.fill_history", error);
  }
  let activity: {
    items: ReturnType<typeof presentActivityItems>;
    hasCursor: boolean;
    nextHref: string | null;
  } | null = null;
  const cursor = requestUrl(request).searchParams.get("cursor");
  try {
    if (dependencies.systemService !== undefined) {
      const page = dependencies.systemService.getActivityPage({
        tapId: tap.id,
        ...(cursor === null ? {} : { cursor }),
      });
      activity = {
        items: presentActivityItems(page.items, display),
        hasCursor: cursor !== null,
        nextHref:
          page.nextCursor === null
            ? null
            : `${tapPagePath(tap.id, "history")}?${new URLSearchParams({ cursor: page.nextCursor })}`,
      };
    }
  } catch (error) {
    report("admin.tap.activity", error);
  }
  return { history: { fills, activity } };
}
