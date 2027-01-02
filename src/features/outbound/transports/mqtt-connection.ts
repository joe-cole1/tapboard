import { randomBytes } from "node:crypto";
import { connect as netConnect, isIP } from "node:net";
import { Duplex, Transform, type TransformCallback } from "node:stream";
import { connect as tlsConnect } from "node:tls";

import { MqttClient } from "mqtt";

import {
  isSafeDnsAddress,
  lookupAll,
  parseBrokerUrl,
  type BrokerAddress,
  type DnsLookupAddress,
  type DnsLookupAll,
} from "../../../infrastructure/network-address.ts";

/** Looking up, connecting and signing in together, and each answer after that. */
export const MQTT_TIMEOUT_MS = 10_000;
/** The same limit as a posted message. */
export const MAX_PAYLOAD_BYTES = 16 * 1024;
/** A payload with its topic and the few bytes around them. */
const MAX_PACKET_BYTES = MAX_PAYLOAD_BYTES + 1_024;
/** The broker hears from Tapboard this often, so each finds out when the other is gone. */
const KEEPALIVE_SECONDS = 30;
const CERTIFICATE_PROBLEM = /CERT|SIGNATURE|ERR_TLS|UNABLE_TO_/u;

/** One broker and how to sign in to it. */
export interface MqttSignIn {
  readonly url: string;
  readonly username: string | null;
  readonly password?: string;
  readonly allowPrivateNetwork: boolean;
}

export interface MqttWill {
  readonly topic: string;
  readonly payload: string;
}

/** Where a checked socket goes. */
export interface MqttTarget extends DnsLookupAddress {
  readonly hostname: string;
  readonly port: number;
  readonly secure: boolean;
}

export interface MqttOptions {
  readonly lookup?: DnsLookupAll;
  readonly open?: (target: MqttTarget) => Duplex;
  readonly timeoutMs?: number;
}

/** Node checks the certificate against the name that was entered, not the address it led to. */
export function openSocket({ hostname, address, family, port, secure }: MqttTarget): Duplex {
  return secure
    ? tlsConnect({ host: address, port, ...(isIP(hostname) === 0 ? { servername: hostname } : {}) })
    : netConnect({ host: address, family, port });
}

/**
 * Leaves out every packet that is too large before it is put together in memory. MQTT 3.1.1 has no
 * way to tell the broker, and a camera's picture on the same broker must not end the connection.
 */
class PacketLimit extends Transform {
  readonly #onTooLarge: () => void;
  /** The start of a packet whose length hasn't arrived yet. */
  #start: Buffer = Buffer.alloc(0);
  #left = 0;
  #skipping = false;

  constructor(onTooLarge: () => void) {
    super();
    this.#onTooLarge = onTooLarge;
  }

  override _transform(chunk: Buffer, _encoding: BufferEncoding, done: TransformCallback): void {
    let rest = Buffer.concat([this.#start, chunk]);
    this.#start = Buffer.alloc(0);
    while (rest.length > 0) {
      if (this.#left === 0) {
        const size = packetSize(rest);
        if (size === "invalid") return done(new Error("The packet's length can't be read"));
        if (size === undefined) {
          this.#start = rest;
          break;
        }
        this.#left = size;
        this.#skipping = size > MAX_PACKET_BYTES;
        if (this.#skipping) this.#onTooLarge();
      }
      const part = rest.subarray(0, this.#left);
      if (!this.#skipping) this.push(part);
      this.#left -= part.length;
      rest = rest.subarray(part.length);
    }
    done();
  }
}

/** The size of the packet that starts here: a type, up to four bytes of length, and the rest. */
function packetSize(bytes: Buffer): number | "invalid" | undefined {
  let length = 0;
  for (let at = 1; at <= 4; at += 1) {
    const byte = bytes[at];
    if (byte === undefined) return undefined;
    length += (byte & 127) * 128 ** (at - 1);
    if (byte < 128) return at + 1 + length;
  }
  return "invalid";
}

/** Why a connection failed, as a code. The error itself can hold the address. */
function problemCode(error: Error & { readonly code?: unknown }): string {
  const { code } = error;
  // The broker's answer to signing in: 4 and 5 are about who it is, the others aren't.
  if (code === 4 || code === 5) return "mqtt_auth_refused";
  if (typeof code === "number") return code <= 3 ? "mqtt_refused" : "mqtt_unreadable";
  return typeof code === "string" && CERTIFICATE_PROBLEM.test(code)
    ? "mqtt_certificate"
    : "mqtt_unreachable";
}

/**
 * Connects and signs in once. The name is looked up for this connection only, every address it has
 * must be allowed, and the socket goes to the one that was checked, so the password reaches only
 * the broker it was entered for.
 */
export async function connectToBroker(
  broker: MqttSignIn,
  stopped: AbortSignal,
  settings: { readonly will?: MqttWill; readonly onTooLarge?: () => void } = {},
  options: MqttOptions = {},
): Promise<{ readonly client: MqttClient } | { readonly problem: string }> {
  let target: BrokerAddress;
  try {
    target = parseBrokerUrl(broker.url);
  } catch {
    return { problem: "mqtt_invalid_settings" };
  }
  const timeout = AbortSignal.timeout(options.timeoutMs ?? MQTT_TIMEOUT_MS);
  const signal = AbortSignal.any([timeout, stopped]);
  const cancelled = new Promise<undefined>((resolve) => {
    signal.addEventListener("abort", () => resolve(undefined), { once: true });
  });
  const ended = () => ({ problem: timeout.aborted ? "mqtt_timeout" : "mqtt_closed_here" });
  if (signal.aborted) return ended();

  const addresses = await Promise.race([
    (options.lookup ?? lookupAll)(target.hostname, { all: true }).catch(() => []),
    cancelled,
  ]);
  if (addresses === undefined) return ended();
  const [approved] = addresses;
  if (approved === undefined) return { problem: "mqtt_not_found" };
  if (addresses.some((address) => !isSafeDnsAddress(address, broker.allowPrivateNetwork)))
    return { problem: "mqtt_address_not_allowed" };

  const client = new MqttClient(
    () => {
      const socket = (options.open ?? openSocket)({ ...target, ...approved });
      const limit = new PacketLimit(settings.onTooLarge ?? (() => undefined));
      const stream = Duplex.from({ readable: socket.pipe(limit), writable: socket });
      // The two halves don't tell each other, so a lost connection would go unnoticed for a while.
      socket.once("close", () => stream.destroy());
      return stream;
    },
    {
      // The version every broker speaks.
      protocolVersion: 4,
      clean: true,
      clientId: `tapboard${randomBytes(6).toString("hex")}`,
      keepalive: KEEPALIVE_SECONDS,
      // Tapboard decides itself when to try again, and what to say then.
      reconnectPeriod: 0,
      resubscribe: false,
      queueQoSZero: false,
      // Its messages hold the user name, topics and values.
      log: () => undefined,
      ...(broker.username === null
        ? {}
        : { username: broker.username, password: broker.password ?? "" }),
      ...(settings.will === undefined
        ? {}
        : { will: { ...settings.will, payload: settings.will.payload, qos: 1, retain: true } }),
    },
  );
  // Without a listener a late error would end the process.
  client.on("error", () => undefined);
  const problem = await new Promise<string | undefined>((resolve) => {
    client.once("connect", () => resolve(undefined));
    client.once("error", (error) => resolve(problemCode(error)));
    client.once("close", () => resolve("mqtt_closed"));
    void cancelled.then(() => resolve(ended().problem));
  });
  if (problem === undefined && !stopped.aborted) return { client };
  client.end(true);
  return { problem: problem ?? "mqtt_closed_here" };
}
