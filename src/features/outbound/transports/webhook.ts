import { request as httpRequest, type RequestOptions as HttpRequestOptions } from "node:http";
import { request as httpsRequest } from "node:https";

import {
  isSafeDnsAddress,
  lookupAll,
  networkHostname,
  parseNetworkUrl,
  validateHeaders,
  type DnsLookupAddress,
  type DnsLookupAll,
} from "../../../infrastructure/network-address.ts";
import type { MessageNamesResolver, StateMessage } from "../messages.ts";
import { DEFAULT_SENTENCE_SETTINGS, type SentenceSettings } from "../sentences.ts";
import { NO_TEMPLATES, type MessageTemplates } from "../template.ts";
import {
  PAYLOAD_FORMATS,
  WEBHOOK_METHODS,
  type PayloadFormat,
  type WebhookMethod,
} from "../types.ts";
import { renderWebhookUrl, type WebhookPathValues } from "../webhook-url.ts";
import { SAMPLES } from "../samples.ts";
import {
  eventNames,
  formatEvent,
  formatState,
  formatTestEvent,
  parseEnvelope,
} from "./formatters.ts";
import {
  boundedErrorCode,
  failureResult,
  successResult,
  type EventEnvelopeInput,
  type TransportAttemptResult,
} from "../transport-types.ts";

const DEFAULT_OVERALL_TIMEOUT_MS = 30_000;
const DEFAULT_CONNECT_TIMEOUT_MS = 10_000;
const DEFAULT_RESPONSE_TIMEOUT_MS = 15_000;
const DEFAULT_MAX_RESPONSE_BYTES = 64 * 1024;
const MAX_RESPONSE_BYTES = 16 * 1024 * 1024;

export type TimerHandle = ReturnType<typeof setTimeout> | number;
type Schedule = (handler: () => void, timeoutMs: number) => TimerHandle;
type Cancel = (handle: TimerHandle) => void;

export interface WebhookResponseLike {
  readonly statusCode?: number | undefined;
  on(event: string, listener: (...args: readonly unknown[]) => void): this;
  destroy?(): void;
}

export interface WebhookRequestLike {
  on(event: string, listener: (...args: readonly unknown[]) => void): this;
  end(data?: string): void;
  destroy?(error?: Error): void;
  abort?(): void;
}

export interface WebhookSocketLike {
  on(event: string, listener: (...args: readonly unknown[]) => void): this;
  once?(event: string, listener: (...args: readonly unknown[]) => void): this;
}

export type WebhookRequestFactory = (
  options: HttpRequestOptions,
  onResponse: (response: WebhookResponseLike) => void,
) => WebhookRequestLike;

type WebhookRequestOptions = HttpRequestOptions & {
  readonly autoSelectFamily: false;
  readonly servername?: string;
};

export interface WebhookDestination {
  readonly url?: string;
  readonly endpoint?: string;
  readonly method?: WebhookMethod;
  readonly pathTemplate?: boolean;
  readonly headers?: Readonly<Record<string, string>>;
  readonly payloadFormat?: PayloadFormat;
  readonly templates?: MessageTemplates;
  readonly showMysteryNames?: boolean;
  /** Also dial private-network addresses (see `isPrivateNetworkAddress`). */
  readonly allowPrivateNetwork?: boolean;
  readonly namesResolver?: MessageNamesResolver;
  /** What a sentence needs to know; without it, times are in UTC. */
  readonly sentence?: SentenceSettings;
}

export interface WebhookTransportOptions {
  readonly request?: WebhookRequestFactory;
  readonly httpRequest?: WebhookRequestFactory;
  readonly httpsRequest?: WebhookRequestFactory;
  readonly dnsLookup?: DnsLookupAll;
  readonly schedule?: Schedule;
  readonly cancel?: Cancel;
  readonly overallTimeoutMs?: number;
  readonly connectTimeoutMs?: number;
  readonly responseTimeoutMs?: number;
  readonly maxResponseBytes?: number;
  readonly userAgent?: string;
}

function boundedDuration(value: number | undefined, fallback: number): number {
  const result = value ?? fallback;
  if (!Number.isSafeInteger(result) || result < 1 || result > 3_600_000) {
    throw new TypeError("Webhook timeout is invalid");
  }
  return result;
}

function boundedResponseBytes(value: number | undefined): number {
  const result = value ?? DEFAULT_MAX_RESPONSE_BYTES;
  if (!Number.isSafeInteger(result) || result < 1 || result > MAX_RESPONSE_BYTES) {
    throw new TypeError("Webhook response limit is invalid");
  }
  return result;
}

function endpoint(destination: WebhookDestination): string {
  const value = destination.url ?? destination.endpoint;
  if (typeof value !== "string") throw new TypeError("Webhook URL is invalid");
  return value;
}

function defaultHttpFactory(
  options: HttpRequestOptions,
  onResponse: (response: WebhookResponseLike) => void,
): WebhookRequestLike {
  return httpRequest(options, (response) => onResponse(response));
}

function defaultHttpsFactory(
  options: HttpRequestOptions,
  onResponse: (response: WebhookResponseLike) => void,
): WebhookRequestLike {
  return httpsRequest(options, (response) => onResponse(response));
}

interface ActiveRequest {
  readonly controller: AbortController;
  request: WebhookRequestLike | undefined;
  settled: boolean;
  resolve: (result: TransportAttemptResult) => void;
  overallTimer: TimerHandle | undefined;
  connectTimer: TimerHandle | undefined;
  responseTimer: TimerHandle | undefined;
}

function statusResult(status: number): TransportAttemptResult {
  if (status >= 200 && status < 300) return successResult(status);
  if (status === 408 || status === 425 || status === 429 || status >= 500) {
    return failureResult("retryable_failure", `webhook_http_${status}`, status);
  }
  if (status >= 300 && status < 400) {
    return failureResult("permanent_failure", "webhook_redirect", status);
  }
  if (status >= 400 && status < 500) {
    return failureResult("permanent_failure", `webhook_http_${status}`, status);
  }
  return failureResult("retryable_failure", "webhook_invalid_status", status);
}

export class WebhookTransport {
  readonly #httpRequest: WebhookRequestFactory;
  readonly #httpsRequest: WebhookRequestFactory;
  readonly #dnsLookup: DnsLookupAll;
  readonly #schedule: Schedule;
  readonly #cancel: Cancel;
  readonly #overallTimeoutMs: number;
  readonly #connectTimeoutMs: number;
  readonly #responseTimeoutMs: number;
  readonly #maxResponseBytes: number;
  readonly #userAgent: string;
  readonly #active = new Set<ActiveRequest>();
  #stopped = false;

  constructor(options: WebhookTransportOptions = {}) {
    this.#httpRequest = options.httpRequest ?? options.request ?? defaultHttpFactory;
    this.#httpsRequest = options.httpsRequest ?? options.request ?? defaultHttpsFactory;
    this.#dnsLookup = options.dnsLookup ?? lookupAll;
    this.#schedule = options.schedule ?? ((handler, timeoutMs) => setTimeout(handler, timeoutMs));
    this.#cancel = options.cancel ?? ((handle) => clearTimeout(handle));
    this.#overallTimeoutMs = boundedDuration(options.overallTimeoutMs, DEFAULT_OVERALL_TIMEOUT_MS);
    this.#connectTimeoutMs = boundedDuration(options.connectTimeoutMs, DEFAULT_CONNECT_TIMEOUT_MS);
    this.#responseTimeoutMs = boundedDuration(
      options.responseTimeoutMs,
      DEFAULT_RESPONSE_TIMEOUT_MS,
    );
    this.#maxResponseBytes = boundedResponseBytes(options.maxResponseBytes);
    const userAgent = options.userAgent ?? "Tapboard/2";
    if (
      typeof userAgent !== "string" ||
      userAgent.length === 0 ||
      Buffer.byteLength(userAgent, "utf8") > 128 ||
      /[\u0000-\u001f\u007f]/u.test(userAgent)
    ) {
      throw new TypeError("Webhook user agent is invalid");
    }
    this.#userAgent = userAgent;
  }

  async sendEvent(
    destination: WebhookDestination,
    envelope: EventEnvelopeInput,
  ): Promise<TransportAttemptResult> {
    return this.#send(
      destination,
      () => {
        const event = parseEnvelope(envelope);
        const { tap } = eventNames(event, destination.namesResolver, false);
        return {
          ...(tap === null ? {} : { "tap.number": tap.number }),
          ...(event.identifiers.equipment_id == null
            ? {}
            : { "equipment.id": event.identifiers.equipment_id }),
        };
      },
      (payloadFormat, templates) =>
        formatEvent(envelope, {
          payloadFormat,
          templates,
          showMystery: destination.showMysteryNames === true,
          namesResolver: destination.namesResolver,
          sentence: destination.sentence ?? DEFAULT_SENTENCE_SETTINGS(),
        }),
    );
  }

  /** A Tap's or Equipment's current state, through the same checks and limits as an event. */
  async sendState(
    destination: WebhookDestination,
    state: StateMessage,
  ): Promise<TransportAttemptResult> {
    return this.#send(
      destination,
      () =>
        state.target === "tap" ? { "tap.number": state.tap.number } : { "equipment.id": state.id },
      (payloadFormat, templates) => {
        if (payloadFormat === "discord") throw new TypeError("Discord has no live state");
        return formatState(state, payloadFormat === "template" ? templates : undefined);
      },
    );
  }

  /** The Test button: one message through the same checks and limits as an event. */
  async sendTest(
    destination: WebhookDestination,
    eventId: string,
    occurredAt: string,
  ): Promise<TransportAttemptResult> {
    return this.#send(
      destination,
      () => ({
        "tap.number": SAMPLES.tap.state.tap.number,
        "equipment.id": SAMPLES.equipment.state.id,
      }),
      (payloadFormat, templates) => formatTestEvent(payloadFormat, eventId, occurredAt, templates),
    );
  }

  async #send(
    destination: WebhookDestination,
    pathValues: () => WebhookPathValues,
    format: (payloadFormat: PayloadFormat, templates: MessageTemplates) => string,
  ): Promise<TransportAttemptResult> {
    if (this.#stopped) return failureResult("permanent_failure", "webhook_stopped");

    let url: URL;
    let body: string;
    let headers: Record<string, string>;
    const method = destination.method ?? "POST";
    try {
      if (!WEBHOOK_METHODS.includes(method)) throw new TypeError("Invalid webhook method");
      const address = endpoint(destination);
      url =
        destination.pathTemplate === false
          ? parseNetworkUrl(address)
          : renderWebhookUrl(address, pathValues);
      const payloadFormat = destination.payloadFormat ?? "standard";
      if (!PAYLOAD_FORMATS.includes(payloadFormat)) {
        throw new TypeError("Webhook payload format is invalid");
      }
      body = format(payloadFormat, destination.templates ?? NO_TEMPLATES);
      headers = validateHeaders(destination.headers);
    } catch (error) {
      if (error instanceof RangeError)
        return failureResult("permanent_failure", "webhook_message_too_large");
      return failureResult("permanent_failure", "webhook_invalid_configuration");
    }

    const controller = new AbortController();
    let addresses: readonly DnsLookupAddress[];
    try {
      addresses = await this.#lookupWithTimeout(networkHostname(url), controller);
    } catch (error) {
      if (this.#stopped) return failureResult("permanent_failure", "webhook_stopped");
      return error instanceof WebhookTimeout
        ? failureResult("retryable_failure", error.code)
        : failureResult("retryable_failure", "webhook_dns_failed");
    }
    if (
      this.#stopped ||
      addresses.length === 0 ||
      addresses.some((item) => !isSafeDnsAddress(item, destination.allowPrivateNetwork === true))
    ) {
      if (this.#stopped) return failureResult("permanent_failure", "webhook_stopped");
      return failureResult("permanent_failure", "webhook_dns_unsafe");
    }
    const approved = addresses[0]!;

    const requestOptions: WebhookRequestOptions = {
      protocol: url.protocol,
      hostname: networkHostname(url),
      ...(url.port.length === 0 ? {} : { port: Number(url.port) }),
      path: `${url.pathname}${url.search}`,
      method,
      family: approved.family,
      // Node 24 enables network-family autoselection by default.  The lookup
      // closure below is deliberately pinned to one already-approved address;
      // do not let net.connect reinterpret it as a multi-address lookup.
      autoSelectFamily: false,
      // Do not reuse a socket that was opened for a prior DNS answer.  Each
      // attempt must dial through the freshly validated lookup closure.
      agent: false,
      headers: {
        ...headers,
        accept: "application/json",
        "content-type": "application/json; charset=utf-8",
        "user-agent": this.#userAgent,
      },
      lookup: (_hostname, options, callback) => {
        if (options.all) {
          callback(null, [{ address: approved.address, family: approved.family }]);
          return;
        }
        callback(null, approved.address, approved.family);
      },
      signal: controller.signal,
      ...(url.protocol === "https:" ? { servername: networkHostname(url) } : {}),
    };

    return this.#requestBody(url, requestOptions, body, controller);
  }

  stop(): void {
    if (this.#stopped) return;
    this.#stopped = true;
    for (const active of this.#active) {
      this.#settle(active, failureResult("retryable_failure", "webhook_stopped"));
    }
  }

  async #lookupWithTimeout(
    hostname: string,
    controller: AbortController,
  ): Promise<readonly DnsLookupAddress[]> {
    return new Promise<readonly DnsLookupAddress[]>((resolve, reject) => {
      const timer = this.#schedule(() => {
        controller.abort();
        reject(new WebhookTimeout("webhook_connect_timeout"));
      }, this.#connectTimeoutMs);
      void this.#dnsLookup(hostname, { all: true }).then(
        (addresses) => {
          this.#cancel(timer);
          if (!Array.isArray(addresses)) {
            reject(new Error("DNS lookup returned invalid addresses"));
            return;
          }
          resolve(addresses);
        },
        () => {
          this.#cancel(timer);
          reject(new Error("DNS lookup failed"));
        },
      );
    });
  }

  #requestBody(
    url: URL,
    requestOptions: HttpRequestOptions,
    body: string,
    controller: AbortController,
  ): Promise<TransportAttemptResult> {
    return new Promise<TransportAttemptResult>((resolve) => {
      const active: ActiveRequest = {
        controller,
        request: undefined,
        settled: false,
        resolve,
        overallTimer: undefined,
        connectTimer: undefined,
        responseTimer: undefined,
      };
      this.#active.add(active);
      active.overallTimer = this.#schedule(() => {
        this.#settle(active, failureResult("retryable_failure", "webhook_timeout"));
      }, this.#overallTimeoutMs);
      active.connectTimer = this.#schedule(() => {
        this.#settle(active, failureResult("retryable_failure", "webhook_connect_timeout"));
      }, this.#connectTimeoutMs);
      active.responseTimer = this.#schedule(() => {
        this.#settle(active, failureResult("retryable_failure", "webhook_response_timeout"));
      }, this.#responseTimeoutMs);

      const onResponse = (response: WebhookResponseLike): void => {
        if (active.settled) return;
        this.#clearTimer(active, "responseTimer");
        active.responseTimer = this.#schedule(() => {
          this.#settle(active, failureResult("retryable_failure", "webhook_response_timeout"));
        }, this.#responseTimeoutMs);
        let bytes = 0;
        let ended = false;
        response.on("data", (chunk: unknown) => {
          if (active.settled || ended) return;
          const size =
            typeof chunk === "string"
              ? Buffer.byteLength(chunk, "utf8")
              : chunk instanceof Uint8Array
                ? chunk.byteLength
                : 0;
          bytes += size;
          if (bytes > this.#maxResponseBytes) {
            this.#settle(active, failureResult("permanent_failure", "webhook_response_too_large"));
            response.destroy?.();
          }
        });
        response.on("error", () => {
          if (!active.settled) {
            this.#settle(active, failureResult("retryable_failure", "webhook_response_error"));
          }
        });
        response.on("aborted", () => {
          if (!active.settled) {
            this.#settle(active, failureResult("retryable_failure", "webhook_response_aborted"));
          }
        });
        response.on("close", () => {
          if (!ended && !active.settled) {
            this.#settle(active, failureResult("retryable_failure", "webhook_response_closed"));
          }
        });
        response.on("end", () => {
          ended = true;
          if (active.settled) return;
          const status = response.statusCode;
          if (typeof status !== "number" || !Number.isSafeInteger(status)) {
            this.#settle(active, failureResult("retryable_failure", "webhook_invalid_status"));
            return;
          }
          this.#settle(active, statusResult(status));
        });
      };

      try {
        const requestFactory = url.protocol === "https:" ? this.#httpsRequest : this.#httpRequest;
        active.request = requestFactory(requestOptions, onResponse);
        // `socket` only means a socket object was assigned.  DNS/TCP/TLS can
        // still be stalled at that point; clear the connect bound only after
        // the actual TCP or TLS connect event on that socket.
        active.request.on("socket", (value: unknown) => {
          if (typeof value !== "object" || value === null) return;
          const socket = value as WebhookSocketLike;
          const connected = (): void => this.#clearTimer(active, "connectTimer");
          if (socket.once !== undefined) {
            socket.once("connect", connected);
            socket.once("secureConnect", connected);
          } else {
            socket.on("connect", connected);
            socket.on("secureConnect", connected);
          }
        });
        active.request.on("error", () => {
          if (!active.settled) {
            this.#settle(active, failureResult("retryable_failure", "webhook_request_error"));
          }
        });
        active.request.end(body);
      } catch {
        this.#settle(active, failureResult("retryable_failure", "webhook_request_error"));
      }
    });
  }

  #clearTimer(active: ActiveRequest, key: "overallTimer" | "connectTimer" | "responseTimer"): void {
    const timer = active[key];
    if (timer !== undefined) this.#cancel(timer);
    active[key] = undefined;
  }

  #settle(active: ActiveRequest, result: TransportAttemptResult): void {
    if (active.settled) return;
    active.settled = true;
    this.#clearTimer(active, "overallTimer");
    this.#clearTimer(active, "connectTimer");
    this.#clearTimer(active, "responseTimer");
    this.#active.delete(active);
    if (result.outcome !== "success") {
      active.controller.abort();
      try {
        active.request?.destroy?.();
        active.request?.abort?.();
      } catch {
        // Request teardown is best effort and never changes the safe result.
      }
    }
    active.resolve(result);
  }
}

class WebhookTimeout extends Error {
  readonly code: string;

  constructor(code: string) {
    super("Webhook timeout");
    this.name = "WebhookTimeout";
    this.code = boundedErrorCode(code, "webhook_timeout");
  }
}
