import type { DatabaseConnection } from "../../infrastructure/database/connection.ts";
import { ApplicationError, isApplicationError } from "../../shared/errors.ts";
import { parseNetworkUrl } from "../../infrastructure/network-address.ts";
import { recordConnectionResult } from "../connectors/repository.ts";
import type { ConnectionTestResult } from "../connectors/types.ts";
import type { SecretsService } from "../secrets/service.ts";
import type { TelemetryActorOptions, TelemetryService } from "../telemetry/service.ts";
import type { TelemetrySource } from "../telemetry/types.ts";
import { checkHeaders, fetchJson, type FetchJson } from "./fetch-json.ts";
import {
  insertSignalInput,
  insertSignalPoll,
  listActivePolls,
  readSignalPoll,
  updateSignalPoll,
  type SignalPoll,
} from "./repository.ts";
import type { SignalService } from "./service.ts";

/**
 * How often an address can be read, in seconds. A Tap's reading is old after 5 minutes unless the
 * operator changes that, so even the longest leaves room for one failed read.
 */
export const POLL_INTERVALS = [5, 10, 30, 60, 120] as const;

const TICK_MS = 1_000;
const MAX_READS_AT_ONCE = 4;
/** This many failures in a row are a problem; one or two are a device that restarts. */
const FAILURES_IN_A_ROW = 3;
/** A device that doesn't answer is asked at most this often. */
const FAILING_INTERVAL_MS = 60_000;

const SECRET_TYPE = "signal";
const SECRET_FIELD = "header";

export interface PollingInput {
  readonly url: string;
  readonly intervalSeconds: number;
  readonly allowPrivateNetwork: boolean;
  /** Empty for none. */
  readonly headerName: string;
  /** Empty keeps the saved value. */
  readonly headerValue: string;
}

export interface PollingSettings extends SignalPoll {
  readonly headerValueSaved: boolean;
}

interface Timing {
  dueAt: number;
  failures: number;
  failingSince: string;
}

export interface PollingServiceDependencies {
  readonly database: DatabaseConnection;
  readonly telemetryService: TelemetryService;
  readonly signalService: SignalService;
  readonly secretsService: Pick<SecretsService, "list" | "upsert" | "remove" | "revealPrivileged">;
  readonly fetch?: FetchJson;
  readonly clock?: () => Date;
  readonly onError?: () => void;
}

function invalid(field: string, message: string): ApplicationError {
  return new ApplicationError({
    category: "validation",
    code: "signals.invalid_polling",
    clientMessage: message,
    details: { field },
  });
}

const missingValue = () => invalid("headerValue", "Enter the header's value.");

/**
 * JSON addresses: Tapboard asks a device for its JSON on a schedule. The answer is then a message
 * like one posted to a JSON webhook, with the same mapping.
 */
export class PollingService {
  readonly #database: DatabaseConnection;
  readonly #telemetry: TelemetryService;
  readonly #signals: SignalService;
  readonly #secrets: PollingServiceDependencies["secretsService"];
  readonly #fetch: FetchJson;
  readonly #clock: () => Date;
  readonly #onError: () => void;
  readonly #timing = new Map<string, Timing>();
  readonly #running = new Map<string, Promise<ConnectionTestResult>>();
  readonly #stop = new AbortController();
  #timer: ReturnType<typeof setInterval> | undefined;

  constructor(dependencies: PollingServiceDependencies) {
    this.#database = dependencies.database;
    this.#telemetry = dependencies.telemetryService;
    this.#signals = dependencies.signalService;
    this.#secrets = dependencies.secretsService;
    this.#fetch = dependencies.fetch ?? fetchJson;
    this.#clock = dependencies.clock ?? (() => new Date());
    this.#onError = dependencies.onError ?? (() => undefined);
  }

  // --- Settings ---

  create(
    input: PollingInput & { readonly name: string },
    options: TelemetryActorOptions = {},
  ): TelemetrySource {
    const checked = this.#check(input);
    if (checked.headerName !== null && input.headerValue === "") throw missingValue();
    return this.#database.withTransaction(() => {
      // Every source has a key. This one's is thrown away here, and no address accepts it.
      const { source } = this.#telemetry.createSource(
        { name: input.name },
        options,
        "json-polling",
      );
      insertSignalInput(this.#database, source.id, false, source.createdAt);
      insertSignalPoll(this.#database, source.id, { ...checked, revision: source.createdAt });
      this.#saveHeaderValue(source.id, checked.headerName, input.headerValue);
      return source;
    });
  }

  getSettings(id: string): PollingSettings {
    return { ...this.#require(id), headerValueSaved: this.#headerValueSaved(id) };
  }

  /**
   * Saves new settings. The secret header's value belongs to the scheme, host and port it was
   * entered for, so another one discards it unless a new value comes along.
   */
  change(id: string, input: PollingInput, revision: string): void {
    const checked = this.#check(input);
    this.#database.withTransaction(() => {
      const before = this.#require(id);
      if (!this.#isActive(id))
        throw new ApplicationError({
          category: "conflict",
          code: "signals.removed",
          clientMessage: "This connection was removed.",
        });
      if (before.revision !== revision)
        throw new ApplicationError({
          category: "conflict",
          code: "signals.polling_changed",
          clientMessage:
            "These settings changed since you opened the page. Check them and save again.",
        });
      if (checked.headerName !== null && input.headerValue === "" && !this.#headerValueSaved(id))
        throw missingValue();
      const at = Math.max(this.#clock().getTime(), Date.parse(before.revision) + 1);
      updateSignalPoll(this.#database, id, { ...checked, revision: new Date(at).toISOString() });
      if (
        this.#headerValueSaved(id) &&
        (checked.headerName === null || new URL(checked.url).origin !== new URL(before.url).origin)
      )
        this.#secrets.remove(SECRET_TYPE, id, SECRET_FIELD, { now: this.#clock });
      this.#saveHeaderValue(id, checked.headerName, input.headerValue);
    });
    // What failed before says nothing about the new settings, which are read at once.
    this.#timing.delete(id);
    this.#signals.unreachable(id, null);
  }

  /** Removes the connection for good, with its header value. */
  remove(id: string, options: TelemetryActorOptions = {}): void {
    this.#database.withTransaction(() => {
      this.#require(id);
      this.#telemetry.disableSource(id, options);
      if (this.#headerValueSaved(id))
        this.#secrets.remove(SECRET_TYPE, id, SECRET_FIELD, { now: this.#clock });
    });
    this.#timing.delete(id);
  }

  #isActive(id: string): boolean {
    return this.#telemetry.getSourceById(id)?.disabledAt === null;
  }

  #require(id: string): SignalPoll {
    const poll = readSignalPoll(this.#database, id);
    if (poll === undefined)
      throw new ApplicationError({
        category: "not_found",
        code: "signals.not_found",
        clientMessage: "Connection not found.",
      });
    return poll;
  }

  #check(input: PollingInput): Omit<SignalPoll, "revision"> {
    let url: string;
    try {
      url = parseNetworkUrl(input.url.trim()).href;
    } catch {
      throw invalid(
        "url",
        "Enter an address that starts with http:// or https://, without a user name or password.",
      );
    }
    if (!POLL_INTERVALS.some((seconds) => seconds === input.intervalSeconds))
      throw invalid("interval", "Choose how often to read the address.");
    const headerName = input.headerName.trim();
    if (headerName === "" && input.headerValue !== "")
      throw invalid("headerName", "Enter the header's name too, such as Authorization.");
    try {
      if (headerName !== "") checkHeaders({ [headerName]: input.headerValue });
    } catch {
      throw invalid("headerName", "This header can't be sent. Check its name and value.");
    }
    return {
      url,
      intervalSeconds: input.intervalSeconds,
      allowPrivateNetwork: input.allowPrivateNetwork,
      headerName: headerName === "" ? null : headerName,
    };
  }

  #headerValueSaved(id: string): boolean {
    return this.#secrets
      .list()
      .some((secret) => secret.integrationType === SECRET_TYPE && secret.recordId === id);
  }

  #saveHeaderValue(id: string, headerName: string | null, value: string): void {
    if (headerName !== null && value !== "")
      this.#secrets.upsert(SECRET_TYPE, id, SECRET_FIELD, value, { now: this.#clock });
  }

  // --- Reading ---

  start(): void {
    if (this.#timer !== undefined || this.#stop.signal.aborted) return;
    this.#timer = setInterval(() => this.tick(), TICK_MS);
    this.#timer.unref();
  }

  stop(): void {
    if (this.#timer !== undefined) clearInterval(this.#timer);
    this.#timer = undefined;
    this.#stop.abort();
  }

  /** Starts a read of every address that is due, the longest overdue first. */
  tick(): void {
    try {
      const now = this.#clock().getTime();
      const due = listActivePolls(this.#database)
        .map(({ id, intervalSeconds }) => {
          const dueAt = this.#timing.get(id)?.dueAt ?? 0;
          // A clock that was set back never leaves an address waiting longer than usual.
          const longest = Math.max(intervalSeconds * 1000, FAILING_INTERVAL_MS);
          return { id, dueAt: dueAt - now > longest ? 0 : dueAt };
        })
        .filter(({ id, dueAt }) => dueAt <= now && !this.#running.has(id))
        .sort((left, right) => left.dueAt - right.dueAt);
      for (const { id } of due.slice(0, Math.max(0, MAX_READS_AT_ONCE - this.#running.size)))
        this.#read(id).catch(this.#onError);
    } catch {
      this.#onError();
    }
  }

  /** The Test button: one ordinary read, now. */
  async test(id: string): Promise<ConnectionTestResult> {
    this.#require(id);
    // A read that is already on its way may still use older settings.
    const running = await this.#running.get(id);
    const result =
      running === undefined || running.outcome === "changed" ? await this.#read(id) : running;
    if (result.outcome !== "changed")
      recordConnectionResult(this.#database, {
        connectionId: id,
        kind: "test",
        outcome: result.outcome,
        code: result.outcome === "ok" ? "tested" : result.code,
        at: this.#clock().toISOString(),
      });
    return result;
  }

  #read(id: string): Promise<ConnectionTestResult> {
    const running = this.#running.get(id);
    if (running !== undefined) return running;
    const read = this.#readOnce(id).finally(() => this.#running.delete(id));
    this.#running.set(id, read);
    return read;
  }

  async #readOnce(id: string): Promise<ConnectionTestResult> {
    const poll = readSignalPoll(this.#database, id);
    if (poll === undefined || !this.#isActive(id)) return { outcome: "changed" };
    const startedAt = this.#clock().getTime();
    const timing = this.#timing.get(id) ?? { dueAt: startedAt, failures: 0, failingSince: "" };
    this.#timing.set(id, timing);
    const usualMs = poll.intervalSeconds * 1000;
    // Counted from when it was due, so a read that starts late doesn't delay all later ones. A
    // test before that counts from now.
    const next = Math.min(timing.dueAt, startedAt) + usualMs;
    timing.dueAt = next > startedAt ? next : startedAt + usualMs;

    const headers = this.#headers(id, poll);
    const answer =
      "problem" in headers
        ? headers
        : await this.#fetch(
            {
              url: poll.url,
              allowPrivateNetwork: poll.allowPrivateNetwork,
              headers: headers.values,
            },
            this.#stop.signal,
          );

    // The connection may have been removed or changed while the device answered.
    if (this.#stop.signal.aborted) return { outcome: "changed" };
    const source = this.#telemetry.getSourceById(id);
    if (
      source === undefined ||
      !this.#isActive(id) ||
      readSignalPoll(this.#database, id)?.revision !== poll.revision
    )
      return { outcome: "changed" };

    if ("problem" in answer) {
      const now = this.#clock();
      if (timing.failures === 0) timing.failingSince = now.toISOString();
      timing.failures += 1;
      if (timing.failures >= FAILURES_IN_A_ROW) {
        timing.dueAt = Math.max(timing.dueAt, startedAt + FAILING_INTERVAL_MS);
        this.#signals.unreachable(id, { code: answer.problem, since: timing.failingSince });
      }
      return { outcome: "problem", code: answer.problem };
    }
    timing.failures = 0;
    const received = this.#signals.receive(source, answer.text);
    return received.outcome === "problem"
      ? { outcome: "problem", code: received.code }
      : { outcome: "ok" };
  }

  #headers(
    id: string,
    { headerName }: SignalPoll,
  ): { readonly values: Record<string, string> } | { readonly problem: string } {
    if (headerName === null) return { values: {} };
    try {
      return {
        values: { [headerName]: this.#secrets.revealPrivileged(SECRET_TYPE, id, SECRET_FIELD) },
      };
    } catch (error) {
      return {
        problem:
          isApplicationError(error) && error.category === "not_found"
            ? "secret_missing"
            : "secrets.key_unusable",
      };
    }
  }
}
