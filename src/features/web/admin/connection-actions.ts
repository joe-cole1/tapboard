import { ApplicationError } from "../../../shared/errors.ts";
import type { IssuedKey } from "../../../shared/web/admin-connections.ts";
import type { SyncResult } from "../../beverages/brewfather/sync.ts";
import {
  validateSetBrewfatherAccountInput,
  validateSetBrewfatherDiscoveryStatusesInput,
  validateSetBrewfatherSyncEnabledInput,
} from "../../beverages/beverage-validation.ts";
import type { EventType } from "../../events/types.ts";
import { MAINTENANCE_PATH } from "../../maintenance/routes.ts";
import {
  validateHeaderSecretValue,
  validateHomeAssistantToken,
  validateWebhookMethod,
} from "../../outbound/outbound-validation.ts";
import type {
  CreateOutboundDestinationInput,
  OutboundDestination,
  OutboundHeader,
  OutboundHeadersInput,
  OutboundSecretHeaderInput,
  OutboundSettingsInput,
  OutboundTransport,
} from "../../outbound/types.ts";
import { STATE_PATH } from "../../read-api/routes.ts";
import type { PollingInput } from "../../signals/polling.ts";
import { validateCreateTelemetrySourceInput } from "../../telemetry/telemetry-validation.ts";
import type { RegisterConnectionMutationsDependencies } from "../contracts.ts";
import { CONNECTIONS_PATH, connectionPath } from "./connection-presentation.ts";
import { scopeFromForm } from "./connection-read-key.ts";
import { EVENT_FIELDS, isTelemetrySource, problemSentence } from "./connection-sentences.ts";
import {
  BREWFATHER_DISCOVERY_FIELDS,
  brewfatherPath,
  DESTINATION_KINDS,
  destinationRevision,
  MAX_HEADER_ROWS,
  outboundDestinationOrNotFound,
  pathFromParams,
  requireOutboundService,
  telemetryUrl,
  webhookUrl,
} from "./connections.ts";
import { actor, type AdminContext } from "./context.ts";
import { invalidForm, isOn } from "./forms.ts";
import { type AdminActionResult, autosaveFieldStrings, validationFieldsFor } from "./http.ts";
import { originOf } from "./tag-address.ts";
import {
  registerFollowUpAction,
  registerFormAction,
  registerKeyAction,
  requireRevision,
} from "./views.ts";

type Form = Readonly<Record<string, string>>;

/** The most a connection's form posts: sixteen headers of 1 KB, or a box for each Tap. */
const FORM = { form: { maxBytes: 65_536, maxFields: 400 }, maxBytes: 65_536 } as const;

/**
 * Fields with a password, a key, or an address that works like one. What is stored to recognize a
 * retry can never be used to guess them.
 */
const isSecretField = (field: string): boolean =>
  /^(?:apiKey|headerValue|password|secret|token|url|webhookUrl|secret_header_\d+_value)$/u.test(
    field,
  );

export function registerConnectionMutations(
  dependencies: RegisterConnectionMutationsDependencies,
): void {
  const { connectionService, database } = dependencies;
  const destinationFor = (params: Form): OutboundDestination =>
    outboundDestinationOrNotFound(requireOutboundService(dependencies), params.id ?? "");
  const checkDestination = (form: Form, params: Form): void =>
    requireRevision(form, destinationRevision(destinationFor(params)));
  const destinationRecord = (params: Form) => {
    const destination = destinationFor(params);
    return { current: settingsResource(destination), revision: destinationRevision(destination) };
  };
  /** For the address and the headers, with what their forms show. Secrets are never in it. */
  const addressRecord = (params: Form) => {
    const destination = destinationFor(params);
    const config = destination.currentVersion?.config;
    return {
      current: {
        ...settingsResource(destination),
        ...(config?.transport === "mqtt"
          ? { url: config.brokerUrl, username: config.username ?? "" }
          : {}),
        staticHeaders: config?.staticHeaders ?? [],
        secretHeaders: (config?.secretHeaders ?? []).map(({ name }) => name),
      },
      revision: destinationRevision(destination),
    };
  };

  registerFollowUpAction(
    dependencies,
    `${CONNECTIONS_PATH}/:id/test`,
    pathFromParams,
    async (_form, _context, { id = "" }, record) => {
      connectionService.get(id);
      // A retry must not test again, so its answer is there before the test starts.
      record({ notice: "The test was started. Its result is in the history below." });
      const result = await connectionService.test(id);
      if (result.outcome === "changed")
        return { notice: "The settings changed during the test, so its result was dropped." };
      return result.outcome === "problem"
        ? { error: `Test failed: ${problemSentence(result.code)}.` }
        : { notice: "Test worked." };
    },
  );

  for (const kind of DESTINATION_KINDS)
    registerFormAction(
      dependencies,
      `${CONNECTIONS_PATH}/new/${kind}`,
      `${CONNECTIONS_PATH}/new/${kind}`,
      (form) => ({
        path: connectionPath(
          requireOutboundService(dependencies).create(destinationFromForm(form, kind)).id,
        ),
        notice: "Connection added.",
      }),
      { ...FORM, secrets: isSecretField },
    );

  /** Reads a JSON address once after it was saved, and says at once if that doesn't work. */
  const readAfterSaving = async (
    id: string,
    saved: string,
    next: string,
  ): Promise<AdminActionResult> => {
    const result = await dependencies.pollingService.test(id);
    return result.outcome === "problem"
      ? {
          path: connectionPath(id),
          error: `${saved} Reading it failed: ${problemSentence(result.code)}.`,
        }
      : { path: next, notice: saved };
  };
  registerFollowUpAction(
    dependencies,
    `${CONNECTIONS_PATH}/new/json-polling`,
    `${CONNECTIONS_PATH}/new/json-polling`,
    async (form, context, _params, record) => {
      const { name } = validateCreateTelemetrySourceInput({ name: form.name });
      const saved = "Connection added.";
      const id = database.withTransaction(() => {
        const created = dependencies.pollingService.create(
          { name, ...pollingFromForm(form) },
          actor(context),
        );
        record({ path: connectionPath(created.id), notice: saved });
        return created.id;
      });
      return readAfterSaving(id, saved, `${connectionPath(id)}/mapping`);
    },
    { ...FORM, secrets: isSecretField },
  );
  registerFollowUpAction(
    dependencies,
    `${CONNECTIONS_PATH}/:id/polling`,
    pathFromParams,
    async (form, _context, { id = "" }, record) => {
      const saved = "Settings saved.";
      database.withTransaction(() => {
        dependencies.pollingService.change(id, pollingFromForm(form), form.updatedAt ?? "");
        record({ notice: saved });
      });
      return readAfterSaving(id, saved, connectionPath(id));
    },
    {
      ...FORM,
      secrets: isSecretField,
      record: ({ id = "" }) => {
        const { revision, url, intervalSeconds, allowPrivateNetwork, headerName } =
          dependencies.pollingService.getSettings(id);
        return { current: { url, intervalSeconds, allowPrivateNetwork, headerName }, revision };
      },
    },
  );

  registerFormAction(
    dependencies,
    `${CONNECTIONS_PATH}/:id/scope`,
    pathFromParams,
    (form, context, { id = "" }) => {
      dependencies.readKeyService.update(
        id,
        { name: form.name, scope: scopeFromForm(dependencies, form) },
        form.updatedAt ?? "",
        actor(context),
      );
    },
    {
      ...FORM,
      notice: "Settings saved.",
      record: ({ id = "" }) => {
        const { name, updatedAt } = dependencies.readKeyService.get(id);
        return { current: { name }, revision: updatedAt };
      },
    },
  );

  const saveSettings = (form: Form, params: Form): OutboundDestination => {
    const destination = destinationFor(params);
    return requireOutboundService(dependencies).updateSettings(
      destination.id,
      settingsFromForm(form, destination.transport),
    );
  };
  registerFormAction(
    dependencies,
    `${CONNECTIONS_PATH}/:id/settings`,
    pathFromParams,
    (form, _context, params) => {
      saveSettings(form, params);
    },
    {
      notice: "Settings saved.",
      validate: checkDestination,
      autosave: {
        handle: (body, _context, params) => {
          const saved = saveSettings(autosaveFieldStrings(body, SETTINGS_FIELDS), params);
          return { resource: settingsResource(saved), revision: destinationRevision(saved) };
        },
        current: destinationRecord,
        validationFields: validationFieldsFor(SETTINGS_FIELDS),
      },
    },
  );

  registerFormAction(
    dependencies,
    `${CONNECTIONS_PATH}/:id/endpoint`,
    pathFromParams,
    (form, _context, params) => {
      const url = requiredAddress(form, "Enter the new address.");
      const { id, transport } = destinationFor(params);
      requireOutboundService(dependencies).changeEndpoint(id, {
        url,
        ...(transport === "mqtt" ? signInFromForm(form) : tokenFromForm(form)),
      });
    },
    {
      ...FORM,
      notice: "Address saved.",
      secrets: isSecretField,
      validate: checkDestination,
      record: addressRecord,
    },
  );

  registerFormAction(
    dependencies,
    `${CONNECTIONS_PATH}/:id/headers`,
    pathFromParams,
    (form, _context, params) => {
      requireOutboundService(dependencies).replaceHeaders(
        destinationFor(params).id,
        headersFromForm(form),
      );
    },
    {
      ...FORM,
      notice: "Headers saved.",
      secrets: isSecretField,
      validate: checkDestination,
      record: addressRecord,
    },
  );

  // Switches: each posts the value it changes to.
  const powerRecord = ({ id = "" }: Form) => {
    if (connectionService.get(id).connectorId === "brewfather") {
      const { enabled, updatedAt } = dependencies.beverageService.getBrewfatherStatus().account!;
      return { current: { enabled }, revision: updatedAt };
    }
    const destination = destinationFor({ id });
    return {
      current: { enabled: destination.enabled },
      revision: destinationRevision(destination),
    };
  };
  const saveEnabled = (form: Form, context: AdminContext, { id = "" }: Form): void => {
    const enabled = switchValue(form, "enabled", "this connection");
    if (connectionService.get(id).connectorId === "brewfather")
      dependencies.beverageService.setBrewfatherSyncEnabled(
        validateSetBrewfatherSyncEnabledInput(enabled),
        actor(context),
      );
    else requireOutboundService(dependencies).setEnabled(id, enabled);
  };
  const enabledNotice = ({ enabled }: Form) => (enabled === "true" ? "Turned on." : "Turned off.");
  registerFormAction(
    dependencies,
    `${CONNECTIONS_PATH}/:id/enabled`,
    pathFromParams,
    (form, context, params) => {
      saveEnabled(form, context, params);
      return { notice: enabledNotice(form) };
    },
    {
      validate: (form, params) => requireRevision(form, powerRecord(params).revision),
      autosave: {
        handle: (body, context, params) => {
          const form = autosaveFieldStrings(body, ["enabled"]);
          saveEnabled(form, context, params);
          const { current, revision } = powerRecord(params);
          return { resource: current, revision, message: enabledNotice(form) };
        },
        current: powerRecord,
        validationFields: validationFieldsFor(["enabled"]),
      },
    },
  );

  const saveRequired = (form: Form, { id = "" }: Form): OutboundDestination =>
    requireOutboundService(dependencies).setRequired(id, switchValue(form, "required", "Required"));
  registerFormAction(
    dependencies,
    `${CONNECTIONS_PATH}/:id/required`,
    pathFromParams,
    (form, _context, params) => {
      saveRequired(form, params);
    },
    {
      notice: "Required setting updated.",
      validate: checkDestination,
      autosave: {
        handle: (body, _context, params) => {
          const saved = saveRequired(autosaveFieldStrings(body, ["required"]), params);
          return { resource: { required: saved.required }, revision: destinationRevision(saved) };
        },
        current: (params) => {
          const destination = destinationFor(params);
          return {
            current: { required: destination.required },
            revision: destinationRevision(destination),
          };
        },
        validationFields: validationFieldsFor(["required"]),
      },
    },
  );

  registerFormAction(
    dependencies,
    `${CONNECTIONS_PATH}/:id/token`,
    pathFromParams,
    (form, _context, { id = "" }) => {
      const token = form.token ?? "";
      if (token === "") invalidForm("A replacement Home Assistant token is required.", "token");
      requireOutboundService(dependencies).setToken(id, token);
    },
    { ...FORM, notice: "Token replaced.", secrets: isSecretField },
  );
  registerFormAction(
    dependencies,
    `${CONNECTIONS_PATH}/:id/token/remove`,
    pathFromParams,
    (_form, _context, { id = "" }) => {
      requireOutboundService(dependencies).removeToken(id);
    },
    { notice: "Token removed. This connection is stopped until you save a new one." },
  );
  registerFormAction(
    dependencies,
    `${CONNECTIONS_PATH}/:id/header-secret`,
    pathFromParams,
    (form, _context, { id = "" }) => {
      const slot = (form.slot ?? "").trim();
      const secret = form.secret ?? "";
      if (slot === "" || secret === "") invalidForm("Enter the new value for the secret header.");
      requireOutboundService(dependencies).setHeaderSecret(id, slot, secret);
    },
    { ...FORM, notice: "Secret header replaced.", secrets: isSecretField },
  );
  registerFormAction(
    dependencies,
    `${CONNECTIONS_PATH}/:id/header-secret/remove`,
    pathFromParams,
    (form, _context, { id = "" }) => {
      const slot = (form.slot ?? "").trim();
      if (slot === "") invalidForm("Choose a secret header.");
      requireOutboundService(dependencies).removeHeaderSecret(id, slot);
    },
    {
      notice: "Secret header value removed. This connection is stopped until you save a new one.",
    },
  );

  registerFormAction(
    dependencies,
    `${CONNECTIONS_PATH}/:id/remove`,
    // Refused, it stays on the page that says why.
    pathFromParams,
    (_form, context, params) => {
      const { id, connectorId } = connectionService.get(params.id ?? "");
      if (connectorId === "brewfather")
        invalidForm("Remove the API key to stop Brewfather updates.");
      if (connectorId === "json-polling") dependencies.pollingService.remove(id, actor(context));
      else if (connectorId === "read-key") dependencies.readKeyService.remove(id, actor(context));
      else if (connectorId === "maintenance-key")
        dependencies.maintenanceKeyService.remove(id, actor(context));
      else if (isTelemetrySource({ connectorId }))
        dependencies.telemetryService.disableSource(id, actor(context));
      else requireOutboundService(dependencies).retire(id);
      return { path: CONNECTIONS_PATH, notice: "Connection removed." };
    },
  );

  registerFormAction(
    dependencies,
    `${CONNECTIONS_PATH}/:id/deliveries/:deliveryId/retry`,
    pathFromParams,
    (_form, _context, params) => {
      const { id } = destinationFor(params);
      if (!requireOutboundService(dependencies).retryDelivery(id, params.deliveryId ?? ""))
        throw new ApplicationError({
          category: "conflict",
          code: "outbound.delivery_not_retryable",
          clientMessage: "That delivery is no longer waiting for retry.",
        });
    },
    { notice: "Sending it again soon." },
  );
  registerFormAction(
    dependencies,
    `${CONNECTIONS_PATH}/:id/deliveries/:deliveryId/dismiss`,
    pathFromParams,
    (_form, _context, params) => {
      const { id } = destinationFor(params);
      if (!requireOutboundService(dependencies).dismissDelivery(id, params.deliveryId ?? ""))
        throw new ApplicationError({
          category: "conflict",
          code: "outbound.delivery_not_dismissible",
          clientMessage: "That delivery is no longer open for dismissal.",
        });
    },
    { notice: "Dismissed. It won't be sent." },
  );

  registerBrewfatherActions(dependencies);
  registerKeyActions(dependencies);
}

function registerBrewfatherActions(dependencies: RegisterConnectionMutationsDependencies): void {
  const { beverageService } = dependencies;
  const BREWFATHER = `${CONNECTIONS_PATH}/brewfather`;
  const returnPath = () => brewfatherPath(dependencies);

  // The page never shows the User ID, so a refusal doesn't name it either.
  const accountRecord = () => {
    const { account, apiKeyConfigured } = beverageService.getBrewfatherStatus();
    return { current: { isKeySaved: apiKeyConfigured }, revision: account?.updatedAt ?? "" };
  };
  const checkAccount = (form: Form): void => requireRevision(form, accountRecord().revision);

  // The User ID and API key identify one account, so they change together; the account keeps
  // its Enabled setting and discovery statuses.
  registerFormAction(
    dependencies,
    `${BREWFATHER}/account`,
    // The first save lands back on the add form if it fails; later ones on the account's page.
    returnPath,
    (form, context) => {
      const input = validateSetBrewfatherAccountInput({
        userId: form.userId,
        ...(form.apiKey ? { apiKey: form.apiKey } : {}),
      });
      beverageService.setBrewfatherAccount(input, actor(context));
    },
    {
      notice: "Brewfather account saved.",
      secrets: isSecretField,
      validate: checkAccount,
      record: accountRecord,
    },
  );
  const statusesRecord = () => {
    const { account } = beverageService.getBrewfatherStatus();
    return {
      current: brewfatherDiscoveryResource(account?.discoveryStatuses ?? []),
      revision: account?.updatedAt ?? "",
    };
  };
  const saveStatuses = (form: Form, context: AdminContext) =>
    beverageService.setBrewfatherDiscoveryStatuses(
      brewfatherDiscoveryStatusesFromForm(form),
      actor(context),
    );
  registerFormAction(
    dependencies,
    `${BREWFATHER}/discovery-statuses`,
    returnPath,
    (form, context) => {
      saveStatuses(form, context);
    },
    {
      notice: "Batch statuses saved.",
      validate: (form) => requireRevision(form, statusesRecord().revision),
      autosave: {
        handle: (body, context) => {
          const saved = saveStatuses(
            autosaveFieldStrings(body, BREWFATHER_DISCOVERY_FIELD_NAMES),
            context,
          );
          return {
            resource: brewfatherDiscoveryResource(saved.discoveryStatuses),
            revision: saved.updatedAt,
          };
        },
        current: statusesRecord,
        validationFields: validationFieldsFor(BREWFATHER_DISCOVERY_FIELD_NAMES),
      },
    },
  );
  registerFollowUpAction(
    dependencies,
    `${BREWFATHER}/sync`,
    returnPath,
    async (_form, _context, _params, record) => {
      // A retry must not ask Brewfather again, so its answer is there before the refresh starts.
      record({ notice: "The refresh was started. Its result is in the history below." });
      const results = await beverageService.syncBrewfather();
      const failed = results.find(
        (result) =>
          result.error !== undefined ||
          result.authenticationFailed ||
          result.linkedErrors > 0 ||
          (result.failures?.length ?? 0) > 0,
      );
      if (failed !== undefined)
        return {
          error: `Brewfather refresh incomplete. ${failed.failures?.[0]?.message ?? "Brewfather did not answer. Try again later."}`,
        };
      const [result] = results;
      if (
        result === undefined ||
        (result.connectionVerified !== true && result.requestLimitReached !== true)
      )
        return {
          notice:
            "Brewfather was not verified. Enable a configured account and try the refresh again.",
        };
      return {
        notice: brewfatherRefreshNotice(
          result,
          beverageService.getBrewfatherStatus().totalLinkedBeverages,
        ),
      };
    },
  );
  registerFormAction(
    dependencies,
    `${BREWFATHER}/remove-key`,
    returnPath,
    (_form, context) => {
      beverageService.removeBrewfatherApiKey(actor(context));
    },
    { notice: "Brewfather API key removed.", validate: checkAccount, record: accountRecord },
  );
}

/** What a page that shows a key explains, for each kind of key. */
function registerKeyActions(dependencies: RegisterConnectionMutationsDependencies): void {
  const { canonicalOrigin, connectionService, signalService, telemetryService } = dependencies;
  const origin = originOf(canonicalOrigin);
  const issued = (
    title: string,
    { id, name }: { readonly id: string; readonly name: string },
    key: string,
    use: Pick<IssuedKey, "kind" | "endpointUrl"> & { readonly isInAddress?: boolean },
  ): IssuedKey => ({ title, name, href: connectionPath(id), key, isInAddress: false, ...use });
  const scale = { kind: "scale", endpointUrl: telemetryUrl(canonicalOrigin, "1") } as const;
  const read = { kind: "read-key", endpointUrl: `${origin}${STATE_PATH}` } as const;
  const maintenance = {
    kind: "maintenance-key",
    endpointUrl: `${origin}${MAINTENANCE_PATH}`,
  } as const;
  const webhook = (id: string, key: string, isInAddress: boolean) =>
    ({
      kind: "json-webhook",
      endpointUrl: webhookUrl(canonicalOrigin, id, isInAddress ? key : undefined),
      isInAddress,
    }) as const;

  registerKeyAction(dependencies, `${CONNECTIONS_PATH}/new/scale`, (form, context) => {
    const { source, initialToken } = telemetryService.createSource(
      validateCreateTelemetrySourceInput({ name: form.name }),
      actor(context),
    );
    return issued("Scale or sensor added", source, initialToken, scale);
  });
  registerKeyAction(dependencies, `${CONNECTIONS_PATH}/new/json-webhook`, (form, context) => {
    const keyInAddress = keyInAddressFromForm(form);
    const { name } = validateCreateTelemetrySourceInput({ name: form.name });
    const { source, token } = signalService.createWebhook({ name, keyInAddress }, actor(context));
    return issued("JSON webhook added", source, token, webhook(source.id, token, keyInAddress));
  });
  registerKeyAction(
    dependencies,
    `${CONNECTIONS_PATH}/new/read-key`,
    (form, context) => {
      const { client, token } = dependencies.readKeyService.create(
        { name: form.name, scope: scopeFromForm(dependencies, form) },
        actor(context),
      );
      return issued("Read key added", client, token, read);
    },
    FORM,
  );
  registerKeyAction(dependencies, `${CONNECTIONS_PATH}/new/maintenance-key`, (form, context) => {
    const { client, token } = dependencies.maintenanceKeyService.create(
      { name: form.name },
      actor(context),
    );
    return issued("Maintenance key added", client, token, maintenance);
  });
  registerKeyAction(
    dependencies,
    `${CONNECTIONS_PATH}/:id/rotate`,
    (form, context, { id = "" }) => {
      const connection = connectionService.get(id);
      const by = actor(context);
      const replaced = (key: string, use: Parameters<typeof issued>[3]) =>
        issued("Key replaced", connection, key, use);
      switch (connection.connectorId) {
        case "read-key":
          return replaced(dependencies.readKeyService.replaceKey(id, by), read);
        case "maintenance-key":
          return replaced(dependencies.maintenanceKeyService.replaceKey(id, by), maintenance);
        case "json-webhook": {
          const keyInAddress = keyInAddressFromForm(form);
          const key = signalService.replaceKey(id, keyInAddress, by);
          return replaced(key, webhook(id, key, keyInAddress));
        }
        default:
          return replaced(telemetryService.rotateSourceKey(id, by).replacementToken, scale);
      }
    },
  );
}

/** The settings of a JSON address, on its add form and on its page. */
function pollingFromForm(form: Form): PollingInput {
  return {
    url: form.url ?? "",
    intervalSeconds: Number(form.interval ?? ""),
    allowPrivateNetwork: isOn(form.allowPrivateNetwork),
    headerName: form.headerName ?? "",
    headerValue: form.headerValue ?? "",
  };
}

/** Where a JSON webhook's device puts its key. */
function keyInAddressFromForm(form: Form): boolean {
  if (form.keyPlace !== "header" && form.keyPlace !== "address")
    invalidForm("Choose where the device puts the key.", "keyPlace");
  return form.keyPlace === "address";
}

/** The live Settings form on a destination's page. */
const SETTINGS_FIELDS = [
  "label",
  ...EVENT_FIELDS.map((field) => field.name),
  "allowPrivateNetwork",
  "webhookMethod",
];

/** A one-click switch posts the value it changes to: "true" or "false". */
function switchValue(form: Form, field: string, label: string): boolean {
  if (form[field] !== "true" && form[field] !== "false") {
    invalidForm(`Choose On or Off for ${label}.`, field);
  }
  return form[field] === "true";
}

/** The Settings form's saved values: never an endpoint, header value or token. */
function settingsResource(destination: OutboundDestination): Record<string, unknown> {
  const config = destination.currentVersion?.config;
  return {
    label: destination.label,
    ...(config?.transport === "webhook" ? { webhookMethod: config.webhookMethod } : {}),
    ...Object.fromEntries(
      EVENT_FIELDS.map((field) => [
        field.name,
        destination.subscriptions.includes(field.eventType),
      ]),
    ),
    ...(config === undefined || config.transport === "home_assistant"
      ? {}
      : { allowPrivateNetwork: config.allowPrivateNetwork }),
  };
}

const BREWFATHER_DISCOVERY_FIELD_NAMES = BREWFATHER_DISCOVERY_FIELDS.map((field) => field.name);

function brewfatherDiscoveryStatusesFromForm(form: Form): readonly string[] {
  return validateSetBrewfatherDiscoveryStatusesInput(
    BREWFATHER_DISCOVERY_FIELDS.filter((field) => isOn(form[field.name])).map(
      (field) => field.status,
    ),
  );
}

function brewfatherDiscoveryResource(
  discoveryStatuses: readonly string[],
): Record<string, boolean> {
  return Object.fromEntries(
    BREWFATHER_DISCOVERY_FIELDS.map((field) => [
      field.name,
      discoveryStatuses.includes(field.status),
    ]),
  );
}

/** What one refresh did, and what is left for later ones. */
export function brewfatherRefreshNotice(result: SyncResult, linkedBeverages: number): string {
  const parts = [
    result.requestLimitReached
      ? "Tapboard reached its hourly request limit for Brewfather."
      : "Brewfather refresh completed.",
  ];
  if (linkedBeverages > 0) {
    parts.push(`Refreshed ${result.linkedSynced} of ${linkedBeverages} linked beverages.`);
    if (result.linkedWaiting > 0)
      parts.push(`${result.linkedWaiting} due for a refresh are waiting for a later sync.`);
    else if (result.linkedSynced < linkedBeverages) parts.push("The others follow in later syncs.");
  }
  return parts.join(" ");
}

function subscriptionsFromForm(form: Form): readonly EventType[] {
  return EVENT_FIELDS.filter((field) => isOn(form[field.name])).map((field) => field.eventType);
}

/** The filled-in static header rows; a row left blank is a header not added, or removed. */
function staticHeadersFromForm(form: Form): readonly OutboundHeader[] {
  const rows: OutboundHeader[] = [];
  for (let index = 0; index < MAX_HEADER_ROWS; index += 1) {
    const name = (form[`static_header_${index}_name`] ?? "").trim();
    const value = form[`static_header_${index}_value`] ?? "";
    if (name === "" && value.trim() === "") continue;
    rows.push({ name, value });
  }
  return rows;
}

/** The filled-in secret header rows; a blank value keeps the stored one, a blank name drops it. */
function secretHeadersFromForm(form: Form): readonly OutboundSecretHeaderInput[] {
  const rows: OutboundSecretHeaderInput[] = [];
  for (let index = 0; index < MAX_HEADER_ROWS; index += 1) {
    const name = (form[`secret_header_${index}_name`] ?? "").trim();
    const slot = (form[`secret_header_${index}_slot`] ?? "").trim();
    const value = form[`secret_header_${index}_value`] ?? "";
    if (name === "" && value.trim() === "") continue;
    rows.push({
      name,
      ...(slot === "" ? {} : { slot }),
      ...(value === "" ? {} : { value: validateHeaderSecretValue(value) }),
    });
  }
  return rows;
}

/** A submitted Home Assistant token, checked before it goes anywhere; blank keeps the stored one. */
function tokenFromForm(form: Form): {
  readonly token?: string;
} {
  return form.token === undefined || form.token === ""
    ? {}
    : { token: validateHomeAssistantToken(form.token) };
}

function requiredAddress(form: Form, message: string): string {
  const url = (form.url ?? "").trim();
  return url === "" ? invalidForm(message, "url") : url;
}

/** A broker's user name and password; a blank password keeps the stored one. */
function signInFromForm(form: Form): {
  readonly username: string | null;
  readonly password?: string;
} {
  const username = (form.username ?? "").trim();
  return {
    username: username === "" ? null : username,
    ...(form.password === undefined || form.password === "" ? {} : { password: form.password }),
  };
}

/** The add form of a destination. */
function destinationFromForm(
  form: Form,
  kind: (typeof DESTINATION_KINDS)[number],
): CreateOutboundDestinationInput {
  if (kind === "mqtt")
    return {
      label: form.label ?? "",
      transport: "mqtt",
      required: isOn(form.required),
      enabled: isOn(form.enabled),
      brokerUrl: requiredAddress(form, "Enter the broker's address."),
      allowPrivateNetwork: isOn(form.allowPrivateNetwork),
      ...signInFromForm(form),
    };
  const transport = kind === "home-assistant" ? "home_assistant" : "webhook";
  const common = {
    label: form.label ?? "",
    transport,
    required: isOn(form.required),
    enabled: isOn(form.enabled),
    subscriptions: subscriptionsFromForm(form),
    staticHeaders: staticHeadersFromForm(form),
    secretHeaders: secretHeadersFromForm(form),
  } as const;
  if (transport === "home_assistant") {
    const baseUrl = (form.baseUrl ?? "").trim();
    if (baseUrl === "") invalidForm("Enter the Home Assistant address.", "baseUrl");
    return { ...common, baseUrl, ...tokenFromForm(form) };
  }
  const webhookUrl = (form.webhookUrl ?? "").trim();
  if (webhookUrl === "") invalidForm("Enter the address to send to.", "webhookUrl");
  return {
    ...common,
    webhookUrl,
    ...(kind === "webhook" ? { webhookMethod: validateWebhookMethod(form.webhookMethod) } : {}),
    payloadFormat:
      kind === "discord" ? "discord" : form.payloadFormat === "names" ? "names" : "standard",
    allowPrivateNetwork: isOn(form.allowPrivateNetwork),
  };
}

/** A destination page's live Settings form. */
function settingsFromForm(form: Form, transport: OutboundTransport): OutboundSettingsInput {
  return {
    label: form.label ?? "",
    ...(transport === "webhook" && form.webhookMethod
      ? { webhookMethod: validateWebhookMethod(form.webhookMethod) }
      : {}),
    ...(transport === "mqtt" ? {} : { subscriptions: subscriptionsFromForm(form) }),
    ...(transport === "home_assistant"
      ? {}
      : { allowPrivateNetwork: isOn(form.allowPrivateNetwork) }),
  };
}

/** A destination page's Headers form, which always posts every row. */
function headersFromForm(form: Form): OutboundHeadersInput {
  return {
    staticHeaders: staticHeadersFromForm(form),
    secretHeaders: secretHeadersFromForm(form),
  };
}
