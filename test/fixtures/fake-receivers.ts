import { EventEmitter } from "node:events";

import {
  createDefaultOutboundRuntime,
  type OutboundRuntime,
  type OutboundRuntimeFactoryOptions,
} from "../../src/application.ts";
import type { WebhookTransportOptions } from "../../src/features/outbound/transports/webhook.ts";
import type { OutboundWorker } from "../../src/features/outbound/worker.ts";

export interface ReceivedMessage {
  /** Host and path. */
  readonly to: string;
  readonly method: string | undefined;
  readonly headers: Readonly<Record<string, unknown>>;
  readonly body: string;
}

/** Every webhook receiver there is, in memory: no request leaves the process. */
export function fakeReceivers() {
  const received: ReceivedMessage[] = [];
  /** The status a receiver answers with; a promise is a slow one, `undefined` a dead one. */
  let answer: (message: ReceivedMessage) => number | undefined | Promise<number | undefined> = () =>
    204;
  const transport: WebhookTransportOptions = {
    dnsLookup: () => Promise.resolve([{ address: "93.184.216.34", family: 4 }]),
    request: (options, onResponse) => {
      const listeners = new Map<string, (...args: readonly unknown[]) => void>();
      return {
        on(event, listener) {
          listeners.set(event, listener);
          return this;
        },
        end(body = "") {
          const message = {
            to: `${options.hostname ?? options.host}${options.path}`,
            method: options.method,
            headers: options.headers as Record<string, unknown>,
            body,
          };
          received.push(message);
          const respond = (statusCode: number | undefined): void => {
            if (statusCode === undefined) {
              listeners.get("error")?.(new Error("nobody is there"));
              return;
            }
            const response = new EventEmitter();
            onResponse(Object.assign(response, { statusCode }));
            response.emit("end");
          };
          const status = answer(message);
          if (status instanceof Promise) void status.then(respond);
          else respond(status);
        },
      };
    },
  };
  let worker: OutboundWorker | undefined;
  return {
    received,
    transport,
    onMessage: (next: typeof answer) => {
      answer = next;
    },
    /**
     * For `createApplication`: the real worker and transports. The worker sends only when a test
     * polls it, or by itself with `start`.
     */
    createOutboundRuntime(
      options: OutboundRuntimeFactoryOptions,
      { now, start = false }: { readonly now?: () => Date; readonly start?: boolean } = {},
    ) {
      const runtime = createDefaultOutboundRuntime(options, {
        webhook: transport,
        ...(now === undefined ? {} : { clock: { now } }),
      });
      worker = runtime.worker as OutboundWorker;
      if (start) return runtime;
      const { start: _start, ...rest } = runtime;
      return { ...rest, start: () => undefined } satisfies OutboundRuntime;
    },
    get worker(): OutboundWorker {
      if (worker === undefined) throw new Error("The application hasn't started");
      return worker;
    },
  };
}
