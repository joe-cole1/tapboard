import type { IncomingMessage, ServerResponse } from "node:http";

import { ML_PER_US_FL_OZ } from "../../shared/forecasting/forecast.ts";
import { ApplicationError } from "../../shared/errors.ts";
import type { SimulationView } from "../../shared/web/admin-simulation.ts";
import { readJsonBody } from "../../infrastructure/http/security/body.ts";
import { sendJson } from "../../infrastructure/http/error-mapper.ts";
import type { Router } from "../../infrastructure/http/router.ts";
import { serializeCsrfCookie } from "../../infrastructure/http/security/cookie.ts";
import { requireAdminMutation, requireWorkspace } from "../admin-api/guards.ts";
import { sendMutation, type AdminIdempotency } from "../admin-api/idempotency.ts";
import { requireSession } from "../auth/http.ts";
import type { AuthService, SessionMaterial } from "../auth/service.ts";
import { adminContext, type AdminContext } from "../web/admin/context.ts";
import { temperature } from "../web/admin/presentation.ts";
import type { UnitSystem } from "../web/admin/units.ts";
import { actionForm } from "../web/admin/views.ts";
import { SIMULATION_MAX_POUR_OUNCES } from "./runner.ts";
import { SCALE_LOADS, type ScaleLoad } from "./types.ts";
import type { SimulationController } from "./ui-types.ts";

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
  readonly authService: AuthService;
  readonly canonicalOrigin?: string;
  /** Kept with the real data, which the Simulation's own reset leaves alone. */
  readonly idempotency?: AdminIdempotency;
  readonly controller: SimulationController;
}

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

/**
 * What the Simulation page shows, as finished text. It names each field, so nothing else that a
 * controller carries gets out.
 */
function projectStatus(controller: SimulationController): SimulationView {
  const current = controller.status();
  const { unitSystem } = current;
  const { field, unit, presets, custom, minimum, maximum } = POUR_SIZES[unitSystem];
  return {
    pour: { field, unit, presets, custom, minimum, maximum },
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
  if (Object.keys(form).some((field) => !fields.includes(field))) {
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

const PAGE = "/admin/simulator";

export function registerSimulationRoutes(dependencies: SimulationRouteDependencies): void {
  const { authService, controller, idempotency, router } = dependencies;

  const workspace = () => (controller.status().enabled ? "simulation" : "live");
  const read = async (
    request: IncomingMessage,
    fields: readonly string[],
  ): Promise<AdminContext & { form: Readonly<Record<string, string>> }> => {
    const form = actionForm(await readJsonBody(request, { maxBytes: 1_024 }));
    onlyFields(form, fields);
    // The workspace checked this too, but the body took a moment to arrive.
    requireAdminMutation(request, authService, dependencies.canonicalOrigin, workspace());
    return { form, ...adminContext(request, authService)! };
  };

  router.post("/api/admin/workspace", async (request, response) => {
    const { form, sessionToken } = await read(request, ["workspace"]);
    if (form.workspace !== "live" && form.workspace !== "simulation") {
      throw new ApplicationError({
        category: "unprocessable",
        code: "workspace.invalid",
        clientMessage: "Choose Live or Simulation.",
        details: { field: "workspace" },
      });
    }
    replaceSession(
      dependencies,
      response,
      await controller.setEnabled(form.workspace === "simulation", sessionToken),
    );
    sendJson(response, 200, { workspace: form.workspace });
  });

  router.get("/api/admin/simulation", (request, response) => {
    // The page asks every second, which must never extend the session.
    requireSession(request, authService, false);
    if (request.headers["x-tapboard-workspace"] !== undefined)
      requireWorkspace(request, workspace());
    sendJson(response, 200, { ...projectStatus(controller) });
  });

  // A retry finds its session replaced, so it can't reset a second time.
  router.post("/api/admin/simulation/actions/reset", async (request, response) => {
    const { form, sessionToken } = await read(request, ["confirm"]);
    requireRunning(controller);
    if (form.confirm !== "true") {
      throw validation("Confirm that you want to replace your simulation and its history.");
    }
    replaceSession(dependencies, response, await controller.reset(sessionToken));
    sendJson(response, 200, {
      path: PAGE,
      notice: "Simulation reset. The original sample Taps are ready.",
    });
  });

  const sensorAction = (
    name: string,
    fields: readonly string[],
    notice: string,
    handle: (form: Readonly<Record<string, string>>) => void,
  ): void => {
    router.post(`/api/admin/simulation/actions/${name}`, async (request, response) => {
      const { form } = await read(request, fields);
      sendMutation(response, idempotency, request, form, () => {
        requireRunning(controller);
        handle(form);
        return { status: 200, body: { path: PAGE, notice } };
      });
    });
  };
  sensorAction(
    "pour",
    ["tapId", "ounces", "milliliters"],
    "Pour started. Watch the remaining beer change on the dashboard.",
    (form) => controller.pour(sensorId(form), pourOunces(form)),
  );
  sensorAction("sensor", ["tapId", "online"], "Sensor updated.", (form) =>
    controller.setOnline(sensorId(form), booleanField(form, "online")),
  );
  sensorAction("load", ["tapId", "load"], "The scale has something else on it now.", (form) => {
    const load = SCALE_LOADS.find((value) => value === form.load);
    if (load === undefined) throw validation("Choose what stands on the scale.");
    controller.setLoad(sensorId(form), load);
  });
  sensorAction("noise", ["tapId", "enabled"], "Reading noise updated.", (form) =>
    controller.setNoise(sensorId(form), booleanField(form, "enabled")),
  );
}
