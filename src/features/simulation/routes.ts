import type { IncomingMessage, ServerResponse } from "node:http";

import { ML_PER_US_FL_OZ } from "../../shared/forecasting/forecast.ts";
import { readJsonBody } from "../../infrastructure/http/security/body.ts";
import { sendJson } from "../../infrastructure/http/error-mapper.ts";
import { readFormBody } from "../../infrastructure/http/form.ts";
import { redirect, sendHtml } from "../../infrastructure/http/html.ts";
import type { Router } from "../../infrastructure/http/router.ts";
import {
  parseCsrfCookie,
  parseSessionCookie,
  serializeCsrfCookie,
} from "../../infrastructure/http/security/cookie.ts";
import type { Renderer } from "../../infrastructure/rendering/renderer.ts";
import { ApplicationError } from "../../shared/errors.ts";
import { adminFailureMessage, reportFailure } from "../../infrastructure/diagnostics.ts";
import type { Logger } from "../../infrastructure/logging.ts";
import type { AuthService, AuthenticatedSession, SessionMaterial } from "../auth/service.ts";
import { signInLocation } from "../web/admin/context.ts";
import { adminBreadcrumbs, adminNav } from "../web/admin/layout.ts";
import { SIMULATION_MAX_POUR_OUNCES } from "./runner.ts";
import { SCALE_LOADS, type ScaleLoad } from "./types.ts";
import type { SimulationController } from "./ui-types.ts";
import { temperature } from "../web/admin/presentation.ts";
import type { UnitSystem } from "../web/admin/units.ts";
import { ADMIN_THEME_COLORS } from "../display/palette.ts";

/** The pours each unit system offers. The field name states the unit its number is in. */
const POUR_SIZES = {
  us: {
    field: "ounces",
    unit: "fl oz",
    presets: [4, 12, 16],
    custom: 8,
    minimum: 1,
    maximum: SIMULATION_MAX_POUR_OUNCES,
    perOunce: 1,
  },
  metric: {
    field: "milliliters",
    unit: "mL",
    presets: [120, 350, 500],
    custom: 250,
    minimum: 30,
    maximum: Math.floor(SIMULATION_MAX_POUR_OUNCES * ML_PER_US_FL_OZ),
    perOunce: ML_PER_US_FL_OZ,
  },
} as const;

/** A pour form's size in US fl oz, from the one size field it carries. */
function pourOunces(form: Readonly<Record<string, string>>): number {
  const size = form.milliliters === undefined ? POUR_SIZES.us : POUR_SIZES.metric;
  const raw = form[size.field];
  const amount =
    raw !== undefined && /^\d{1,4}(?:\.\d{1,2})?$/u.test(raw) ? Number(raw) : Number.NaN;
  const extra = size === POUR_SIZES.metric && form.ounces !== undefined;
  if (extra || !(amount >= size.minimum && amount <= size.maximum)) {
    throw validation(`Enter a pour from ${size.minimum} to ${size.maximum} ${size.unit}.`);
  }
  return amount / size.perOunce;
}

export interface SimulationRouteDependencies {
  readonly router: Router;
  readonly renderer: Renderer;
  readonly authService: AuthService;
  readonly canonicalOrigin?: string;
  readonly logger?: Logger;
  readonly controller: SimulationController;
}

interface AdminContext {
  readonly session: AuthenticatedSession;
  readonly sessionToken: string;
  readonly csrfToken: string;
}

function adminContext(request: IncomingMessage, auth: AuthService): AdminContext | undefined {
  try {
    const sessionToken = parseSessionCookie(request.headers.cookie);
    if (sessionToken === undefined) return undefined;
    const session = auth.authenticateSession(sessionToken);
    if (session === undefined) return undefined;
    return {
      session,
      sessionToken,
      csrfToken: parseCsrfCookie(request.headers.cookie) ?? "",
    };
  } catch {
    return undefined;
  }
}

/** Project fields explicitly even if a controller implementation carries extra state. */
/** The Simulation page's words for a sensor's status. */
const SENSOR_STATUS_LABELS: Readonly<Record<string, string>> = {
  stopped: "Stopped",
  offline: "Paused",
  unassigned: "No Filled Keg",
  unavailable: "Retired",
  settling: "Settling",
  ready: "Ready",
  pouring: "Pouring",
  empty: "Empty",
  error: "Needs attention",
};

const LOAD_LABELS: Readonly<Record<ScaleLoad, string>> = {
  keg: "Its keg, as usual",
  nothing: "Nothing",
  empty_keg: "An empty keg",
  known_weight: "A 25 lb (11.3 kg) weight",
};

/** What the Simulation page and its script show: finished text, so both always agree. */
function projectStatus(controller: SimulationController) {
  const current = controller.status();
  const { unitSystem } = current;
  return {
    enabled: current.enabled,
    revision: current.revision,
    changing: current.changing,
    sensors: current.sensors.map((sensor) => ({
      tapId: sensor.tapId,
      tapNumber: sensor.tapNumber,
      label: sensor.label,
      remainingMl: sensor.remainingMl,
      remainingLabel: remainingLabel(sensor.remainingMl, unitSystem),
      temperatureLabel: temperature(sensor.temperatureC, unitSystem),
      online: sensor.online,
      noiseEnabled: sensor.noiseEnabled,
      pouring: sensor.pouring,
      status: sensor.status,
      statusLabel: SENSOR_STATUS_LABELS[sensor.status] ?? "Unavailable",
      // A one-ounce pour needs a ready, online, idle sensor with an ounce left.
      pourBlocked:
        current.changing ||
        sensor.status !== "ready" ||
        !sensor.online ||
        sensor.pouring ||
        sensor.remainingMl < ML_PER_US_FL_OZ,
      error: sensor.error,
      loads:
        sensor.load === null
          ? []
          : SCALE_LOADS.map((value) => ({
              value,
              label: LOAD_LABELS[value],
              current: value === sensor.load,
            })),
    })),
    messages: current.messages.map(({ key, label, topic, json }) => ({ key, label, topic, json })),
    readAnswer: current.readAnswer,
  };
}

/** Two decimals, so a single pour is visible. */
function remainingLabel(ml: number, unitSystem: UnitSystem): string {
  return unitSystem === "metric"
    ? `${(ml / 1_000).toFixed(2)} L`
    : `${(ml / (128 * ML_PER_US_FL_OZ)).toFixed(2)} gal`;
}

function validation(message: string): ApplicationError {
  return new ApplicationError({
    category: "validation",
    code: "simulation.invalid_form",
    clientMessage: message,
  });
}

function onlyFields(form: Readonly<Record<string, string>>, fields: readonly string[]): void {
  if (Object.keys(form).some((field) => field !== "_csrf" && !fields.includes(field))) {
    throw validation("The form contains an unsupported field. Reload and try again.");
  }
}

function booleanField(form: Readonly<Record<string, string>>, name: string): boolean {
  if (form[name] !== "true" && form[name] !== "false") {
    throw validation("Choose a valid sensor setting.");
  }
  return form[name] === "true";
}

function sensorId(form: Readonly<Record<string, string>>): string {
  const value = form.tapId;
  if (value === undefined || !/^[A-Za-z0-9_-]{1,128}$/u.test(value)) {
    throw validation("Choose a sample Tap.");
  }
  return value;
}

function requireRunning(controller: SimulationController): void {
  const status = controller.status();
  if (status.changing || !status.enabled) {
    throw new ApplicationError({
      category: "conflict",
      code: "simulation.not_running",
      clientMessage: status.changing
        ? "Simulation is changing. Wait a moment and try again."
        : "Enable simulation before changing a sensor.",
    });
  }
}

function messageLocation(path: string, kind: "notice" | "error", message: string): string {
  return `${path}?${kind}=${encodeURIComponent(message.slice(0, 240))}`;
}

function replaceSession(
  dependencies: SimulationRouteDependencies,
  response: ServerResponse,
  material: SessionMaterial,
): void {
  response.setHeader("set-cookie", [
    material.cookie,
    serializeCsrfCookie(material.csrfToken, material.absoluteExpiresAt, {
      secure: dependencies.canonicalOrigin?.startsWith("https://") === true,
    }),
  ]);
}

interface Action {
  readonly path: string;
  readonly fields: readonly string[];
  readonly notice: string;
  readonly returnPath?: string;
  readonly enhance?: boolean;
  readonly handle: (
    form: Readonly<Record<string, string>>,
    context: AdminContext,
    response: ServerResponse,
  ) => void | Promise<void>;
}

function registerAction(dependencies: SimulationRouteDependencies, action: Action): void {
  dependencies.router.post(action.path, async (request, response) => {
    const enhanced = action.enhance === true && request.headers.accept === "application/json";
    const context = adminContext(request, dependencies.authService);
    try {
      if (context === undefined)
        throw new ApplicationError({
          category: "forbidden",
          code: "auth.mutation_forbidden",
          clientMessage: "The form could not be authorized. Reload and try again.",
        });
      const form = await readFormBody(request, { maxBytes: 1_024, maxFields: 4 });
      const authorized = dependencies.authService.authorizeCookieMutation({
        cookieHeader: request.headers.cookie,
        originHeader: request.headers.origin,
        csrfHeader: form._csrf,
        canonicalOrigin: dependencies.canonicalOrigin,
      });
      if (context === undefined || authorized?.id !== context.session.id) {
        throw new ApplicationError({
          category: "forbidden",
          code: "auth.mutation_forbidden",
          clientMessage: "The form could not be authorized. Reload and try again.",
        });
      }
      onlyFields(form, action.fields);
      await action.handle(form, context, response);
      if (enhanced) {
        sendJson(response, 200, {
          message: action.notice,
          state: projectStatus(dependencies.controller),
        });
      } else {
        redirect(
          response,
          messageLocation(action.returnPath ?? "/admin/simulator", "notice", action.notice),
        );
      }
    } catch (error) {
      if (response.headersSent) throw error;
      const failure = reportFailure(error, {
        operation: `admin.simulation:${action.path}`,
        ...(dependencies.logger ? { logger: dependencies.logger } : {}),
      });
      const message =
        context === undefined
          ? "The form could not be authorized. Reload and try again."
          : adminFailureMessage(
              failure,
              "The simulation change could not be completed. Try again.",
            );
      if (enhanced) {
        sendJson(response, failure.status, {
          message,
          code: failure.code,
          ...(failure.reference ? { reference: failure.reference } : {}),
        });
      } else {
        redirect(
          response,
          messageLocation(action.returnPath ?? "/admin/simulator", "error", message),
        );
      }
    }
  });
}

export function registerSimulationRoutes(dependencies: SimulationRouteDependencies): void {
  const { controller, router } = dependencies;
  router.get("/admin/simulator", (request, response) => {
    const context = adminContext(request, dependencies.authService);
    if (context === undefined) {
      redirect(response, signInLocation(request.url));
      return;
    }
    try {
      const query = new URL(request.url ?? "/", "http://tapboard.local").searchParams;
      const state = projectStatus(controller);
      const workspace = {
        enabled: state.enabled,
        revision: state.revision,
        changing: state.changing,
      };
      const breadcrumbs = adminBreadcrumbs("/admin/simulator", "/admin/simulator", "Simulation");
      sendHtml(
        response,
        200,
        dependencies.renderer.render("/admin/simulator", {
          page: {
            title: "Simulation",
            path: "/admin/simulator",
            breadcrumbs,
            csrfToken: context.csrfToken,
            themeColors: ADMIN_THEME_COLORS,
            workspace,
            notice: query.get("notice")?.slice(0, 240),
            error: query.get("error")?.slice(0, 240),
          },
          nav: adminNav("/admin/simulator", breadcrumbs),
          workspace,
          simulation: { ...state, pour: POUR_SIZES[controller.status().unitSystem] },
        }),
      );
    } catch (error) {
      if (response.headersSent) throw error;
      const failure = reportFailure(error, {
        operation: "admin.simulation.page",
        ...(dependencies.logger ? { logger: dependencies.logger } : {}),
      });
      const failureCrumbs = adminBreadcrumbs(
        "/admin/simulator",
        "/admin/simulator",
        "Simulation unavailable",
      );
      sendHtml(
        response,
        failure.status,
        dependencies.renderer.render("/admin/error", {
          page: {
            title: "Simulation unavailable",
            path: "/admin/simulator",
            breadcrumbs: failureCrumbs,
            csrfToken: context.csrfToken,
            themeColors: ADMIN_THEME_COLORS,
            error: adminFailureMessage(failure, "The Simulation page could not be loaded."),
          },
          nav: adminNav("/admin/simulator", failureCrumbs),
        }),
      );
    }
  });

  router.post("/api/admin/workspace", async (request, response) => {
    const input = await readJsonBody(request, { maxBytes: 128 });
    const workspace =
      input !== null && typeof input === "object" && "workspace" in input
        ? input.workspace
        : undefined;
    if (workspace !== "live" && workspace !== "simulation") {
      throw new ApplicationError({
        category: "unprocessable",
        code: "workspace.invalid",
        clientMessage: "Choose Live or Simulation.",
        details: { field: "workspace" },
      });
    }
    const context = adminContext(request, dependencies.authService);
    if (context === undefined) {
      throw new ApplicationError({
        category: "unauthorized",
        code: "auth.unauthorized",
        clientMessage: "Sign in to continue.",
      });
    }
    replaceSession(
      dependencies,
      response,
      await controller.setEnabled(workspace === "simulation", context.sessionToken),
    );
    sendJson(response, 200, { workspace });
  });

  router.get("/api/admin/simulation", (request, response) => {
    if (adminContext(request, dependencies.authService) === undefined) {
      sendJson(response, 401, {
        error: { code: "auth.unauthorized", message: "Sign in to view the Simulator." },
      });
      return;
    }
    try {
      sendJson(response, 200, { ...projectStatus(controller) });
    } catch (error) {
      if (response.headersSent) throw error;
      const failure = reportFailure(error, {
        operation: "admin.simulation.status",
        ...(dependencies.logger ? { logger: dependencies.logger } : {}),
      });
      sendJson(response, failure.status, {
        error: {
          code: failure.code,
          message: adminFailureMessage(failure, "The Simulator status could not be loaded."),
          ...(failure.reference ? { reference: failure.reference } : {}),
        },
      });
    }
  });

  registerAction(dependencies, {
    path: "/admin/simulation/enable",
    fields: [],
    notice: "Simulation enabled. Your saved sample workspace is ready.",
    handle: async (_form, context, response) => {
      replaceSession(
        dependencies,
        response,
        await controller.setEnabled(true, context.sessionToken),
      );
    },
  });
  registerAction(dependencies, {
    path: "/admin/simulation/disable",
    fields: [],
    notice: "Simulation ended. Your sample workspace is saved for next time.",
    handle: async (_form, context, response) => {
      replaceSession(
        dependencies,
        response,
        await controller.setEnabled(false, context.sessionToken),
      );
    },
  });
  registerAction(dependencies, {
    path: "/admin/simulation/reset",
    fields: ["confirm"],
    notice: "Simulation reset. The original sample Taps are ready.",
    handle: async (form, context, response) => {
      requireRunning(controller);
      if (form.confirm !== "yes") {
        throw validation("Confirm that you want to replace your simulation and its history.");
      }
      replaceSession(dependencies, response, await controller.reset(context.sessionToken));
    },
  });
  registerAction(dependencies, {
    path: "/admin/simulation/pour",
    fields: ["tapId", "ounces", "milliliters"],
    notice: "Pour started. Watch the remaining beer change on the dashboard.",
    enhance: true,
    handle: (form) => {
      requireRunning(controller);
      controller.pour(sensorId(form), pourOunces(form));
    },
  });
  registerAction(dependencies, {
    path: "/admin/simulation/sensor",
    fields: ["tapId", "online"],
    notice: "Sensor updated.",
    enhance: true,
    handle: (form) => {
      requireRunning(controller);
      controller.setOnline(sensorId(form), booleanField(form, "online"));
    },
  });
  registerAction(dependencies, {
    path: "/admin/simulation/load",
    fields: ["tapId", "load"],
    notice: "The scale has something else on it now.",
    handle: (form) => {
      requireRunning(controller);
      const load = SCALE_LOADS.find((value) => value === form.load);
      if (load === undefined) throw validation("Choose what stands on the scale.");
      controller.setLoad(sensorId(form), load);
    },
  });
  registerAction(dependencies, {
    path: "/admin/simulation/noise",
    fields: ["tapId", "enabled"],
    notice: "Reading noise updated.",
    enhance: true,
    handle: (form) => {
      requireRunning(controller);
      controller.setNoise(sensorId(form), booleanField(form, "enabled"));
    },
  });
}
