import { createServer, type AddressInfo, type Socket } from "node:net";
import { createServer as createTlsServer } from "node:tls";

import {
  openSocket,
  type MqttOptions,
} from "../../src/features/outbound/transports/mqtt-connection.ts";

export interface BrokerMessage {
  readonly topic: string;
  readonly payload: string;
  readonly retain: boolean;
}

export interface FakeBrokerOptions {
  /** Needed to sign in; without it everyone may. */
  readonly login?: { readonly username: string; readonly password: string };
  readonly tls?: { readonly key: string; readonly cert: string };
  readonly port?: number;
}

const text = (value: string): Buffer => {
  const bytes = Buffer.from(value, "utf8");
  const length = Buffer.alloc(2);
  length.writeUInt16BE(bytes.length);
  return Buffer.concat([length, bytes]);
};

function packet(first: number, body: Buffer): Buffer {
  const length: number[] = [];
  let rest = body.length;
  do {
    length.push((rest % 128) + (rest >= 128 ? 128 : 0));
    rest = Math.floor(rest / 128);
  } while (rest > 0);
  return Buffer.concat([Buffer.from([first, ...length]), body]);
}

/** Take one packet off the front of `buffer`, or undefined when it is incomplete. */
function takePacket(buffer: Buffer): { first: number; body: Buffer; rest: Buffer } | undefined {
  let length = 0;
  for (let at = 1; at <= 4; at += 1) {
    const byte = buffer[at];
    if (byte === undefined) return undefined;
    length += (byte & 127) * 128 ** (at - 1);
    if (byte >= 128) continue;
    const end = at + 1 + length;
    if (buffer.length < end) return undefined;
    return { first: buffer[0]!, body: buffer.subarray(at + 1, end), rest: buffer.subarray(end) };
  }
  throw new Error("The fake broker got a length it can't read");
}

/** Reads one text and says where the next field starts. */
function takeText(body: Buffer, at: number): [value: string, next: number] {
  const end = at + 2 + body.readUInt16BE(at);
  return [body.toString("utf8", at + 2, end), end];
}

const matches = (filter: string, topic: string): boolean => {
  if (topic.startsWith("$") && /^[#+]/u.test(filter)) return false;
  const [want, have] = [filter.split("/"), topic.split("/")];
  for (const [index, level] of want.entries()) {
    if (level === "#") return true;
    if (have[index] === undefined || (level !== "+" && level !== have[index])) return false;
  }
  return want.length === have.length;
};

interface Client {
  readonly socket: Socket;
  readonly filters: string[];
  will: BrokerMessage | undefined;
}

/** A loopback-only MQTT 3.1.1 broker that speaks real bytes and records what it was sent. */
export async function startFakeBroker(options: FakeBrokerOptions = {}) {
  const clients = new Set<Client>();
  const sockets = new Set<Socket>();
  const retained = new Map<string, string>();
  const published: BrokerMessage[] = [];
  const logins: { readonly username: string | null; readonly password: string | null }[] = [];
  const subscriptions: string[][] = [];
  const behaviour = {
    /** Say nothing after a connection was made. */
    silent: false,
    /** The CONNACK code to refuse everyone with. */
    refuseWith: 0,
    /** Take messages, but never confirm them. */
    unconfirmed: false,
    /** Topics nobody may read. */
    forbidden: new Set<string>(),
  };

  const deliver = (message: BrokerMessage): void => {
    if (message.retain) {
      if (message.payload === "") retained.delete(message.topic);
      else retained.set(message.topic, message.payload);
    }
    // What arrives live never carries the mark of a stored message.
    for (const { socket, filters } of clients)
      if (filters.some((filter) => matches(filter, message.topic)))
        send(socket, { ...message, retain: false });
  };
  const send = (socket: Socket, { topic, payload, retain }: BrokerMessage): void => {
    socket.write(
      packet(0x30 | (retain ? 1 : 0), Buffer.concat([text(topic), Buffer.from(payload, "utf8")])),
    );
  };

  const onSocket = (socket: Socket): void => {
    sockets.add(socket);
    const client: Client = { socket, filters: [], will: undefined };
    const gone = (): void => {
      sockets.delete(socket);
      if (!clients.delete(client) || client.will === undefined) return;
      published.push(client.will);
      deliver(client.will);
    };
    socket.on("close", gone);
    socket.on("error", () => undefined);
    let buffer: Buffer = Buffer.alloc(0);
    socket.on("data", (chunk: Buffer) => {
      buffer = Buffer.concat([buffer, chunk]);
      for (let next = takePacket(buffer); next !== undefined; next = takePacket(buffer)) {
        buffer = next.rest;
        onPacket(socket, client, next.first, next.body);
      }
    });
  };

  const onPacket = (socket: Socket, client: Client, first: number, body: Buffer): void => {
    switch (first >> 4) {
      case 1: {
        const flags = body[7]!;
        let at = 10;
        const next = (): string => {
          const [value, end] = takeText(body, at);
          at = end;
          return value;
        };
        next();
        if (flags & 4) client.will = { topic: next(), payload: next(), retain: (flags & 32) !== 0 };
        const username = flags & 128 ? next() : null;
        const password = flags & 64 ? next() : null;
        logins.push({ username, password });
        if (behaviour.silent) return;
        const { login } = options;
        const wrong =
          login !== undefined && (login.username !== username || login.password !== password);
        const code = behaviour.refuseWith || (wrong ? 5 : 0);
        socket.write(Buffer.from([0x20, 2, 0, code]));
        if (code === 0) clients.add(client);
        else socket.end();
        return;
      }
      case 3: {
        const [topic, end] = takeText(body, 0);
        const confirm = (first & 6) !== 0;
        const message = {
          topic,
          payload: body.toString("utf8", confirm ? end + 2 : end),
          retain: (first & 1) !== 0,
        };
        published.push(message);
        if (confirm && !behaviour.unconfirmed)
          socket.write(Buffer.concat([Buffer.from([0x40, 2]), body.subarray(end, end + 2)]));
        deliver(message);
        return;
      }
      case 8: {
        const filters: string[] = [];
        for (let at = 2; at < body.length; at += 1) {
          const [filter, end] = takeText(body, at);
          filters.push(filter);
          at = end;
        }
        subscriptions.push(filters);
        const answers = filters.map((filter) => (behaviour.forbidden.has(filter) ? 128 : 0));
        socket.write(packet(0x90, Buffer.concat([body.subarray(0, 2), Buffer.from(answers)])));
        const allowed = filters.filter((filter) => !behaviour.forbidden.has(filter));
        client.filters.push(...allowed);
        for (const [topic, payload] of retained)
          if (allowed.some((filter) => matches(filter, topic)))
            send(socket, { topic, payload, retain: true });
        return;
      }
      case 10: {
        for (let at = 2; at < body.length;) {
          const [filter, end] = takeText(body, at);
          const index = client.filters.indexOf(filter);
          if (index !== -1) client.filters.splice(index, 1);
          at = end;
        }
        socket.write(Buffer.concat([Buffer.from([0xb0, 2]), body.subarray(0, 2)]));
        return;
      }
      case 12:
        socket.write(Buffer.from([0xd0, 0]));
        return;
      case 14:
        client.will = undefined;
        socket.end();
    }
  };

  const listen = (server: ReturnType<typeof createServer>, port: number) =>
    new Promise<number>((resolve) => {
      server.listen(port, "127.0.0.1", () => resolve((server.address() as AddressInfo).port));
    });
  const open = () =>
    options.tls === undefined
      ? createServer(onSocket)
      : createTlsServer(options.tls, onSocket).on("tlsClientError", () => undefined);
  let server = open();
  const port = await listen(server, options.port ?? 0);
  const drop = (): void => {
    for (const socket of sockets) socket.destroy();
  };
  const close = (): Promise<void> => {
    drop();
    return new Promise((resolve) => server.close(() => resolve()));
  };

  return {
    port,
    behaviour,
    retained,
    /** Everything it was sent, last wills included, in order. */
    published,
    logins,
    subscriptions,
    get connected(): number {
      return clients.size;
    },
    /** A device sends a message. */
    publish: (topic: string, payload: string, retain = false) =>
      deliver({ topic, payload, retain }),
    /** Cuts every connection, as a restart does; new ones are welcome. */
    drop,
    close,
    async reopen(): Promise<void> {
      server = open();
      await listen(server, port);
    },
  };
}

export type FakeBroker = Awaited<ReturnType<typeof startFakeBroker>>;

/**
 * Any address leads to the fake broker, so tests can use ordinary names. The checks on the address
 * it was looked up as still run; `address` is that answer.
 */
export function toFakeBroker(
  broker: { readonly port: number },
  address = "192.168.1.20",
): Required<Pick<MqttOptions, "lookup" | "open">> & { readonly dialled: string[] } {
  const dialled: string[] = [];
  return {
    dialled,
    lookup: () => Promise.resolve([{ address, family: address.includes(":") ? 6 : 4 }]),
    open: (target) => {
      dialled.push(`${target.address}:${target.port}`);
      return openSocket({ ...target, address: "127.0.0.1", family: 4, port: broker.port });
    },
  };
}
