import { createHash } from "node:crypto";
import { createServer, type IncomingHttpHeaders } from "node:http";
import type { AddressInfo, Socket } from "node:net";

interface FakeEntity {
  readonly state: string;
  readonly name?: string;
  readonly unit?: string;
  /** It shows what Tapboard sent as live state. */
  readonly fromTapboard?: boolean;
}

/** A loopback-only Home Assistant WebSocket endpoint that records what it was sent. */
export interface FakeHomeAssistant {
  readonly baseUrl: string;
  /** The entity IDs of each subscription, in order. */
  readonly subscriptions: (readonly string[])[];
  /** Changes an entity, or removes it, and tells everyone who asked for it. */
  set(id: string, entity: FakeEntity | null): void;
  /** Cuts every connection, as a restart does; new ones are welcome. */
  drop(): void;
  /** Request headers of each WebSocket upgrade, in order. */
  readonly upgrades: IncomingHttpHeaders[];
  /** `event_data.event_id` of each fired event, in order. */
  readonly eventIds: string[];
  /** The live state messages it got, in order. */
  readonly states: Record<string, unknown>[];
  close(): Promise<void>;
}

function textFrame(value: unknown): Buffer {
  const payload = Buffer.from(JSON.stringify(value), "utf8");
  if (payload.length <= 125) return Buffer.concat([Buffer.from([0x81, payload.length]), payload]);
  const header = Buffer.alloc(10);
  header.set([0x81, 127]);
  header.writeBigUInt64BE(BigInt(payload.length), 2);
  return Buffer.concat([header, payload]);
}

/** Take one masked client frame off the front of `buffer`, or undefined when it is incomplete. */
function takeFrame(buffer: Buffer): { opcode: number; text: string; rest: Buffer } | undefined {
  if (buffer.length < 2) return undefined;
  const short = buffer[1]! & 0x7f;
  const maskAt = short === 126 ? 4 : 2;
  if (short === 127) throw new Error("The fake server does not accept long frames");
  if (buffer.length < maskAt + 4) return undefined;
  const length = short === 126 ? buffer.readUInt16BE(2) : short;
  const start = maskAt + 4;
  if (buffer.length < start + length) return undefined;
  const mask = buffer.subarray(maskAt, start);
  const data = Buffer.from(buffer.subarray(start, start + length));
  for (let index = 0; index < data.length; index += 1) data[index]! ^= mask[index % 4]!;
  return {
    opcode: buffer[0]! & 0x0f,
    text: data.toString("utf8"),
    rest: buffer.subarray(start + length),
  };
}

export async function startFakeHomeAssistant(port = 0): Promise<FakeHomeAssistant> {
  const upgrades: IncomingHttpHeaders[] = [];
  const eventIds: string[] = [];
  const states: Record<string, unknown>[] = [];
  const subscriptions: (readonly string[])[] = [];
  const entities = new Map<string, FakeEntity>();
  const attributes = ({ name, unit, fromTapboard }: FakeEntity) => ({
    ...(fromTapboard === undefined ? {} : { tapboard_state: fromTapboard }),
    ...(name === undefined ? {} : { friendly_name: name }),
    ...(unit === undefined ? {} : { unit_of_measurement: unit }),
  });
  /** Which entities each connection asked for. */
  const listeners = new Map<Socket, { id: number; ids: ReadonlySet<string> }>();
  const sockets = new Set<Socket>();
  const server = createServer();
  server.on("upgrade", (request, stream) => {
    const socket = stream as Socket;
    sockets.add(socket);
    socket.on("close", () => {
      sockets.delete(socket);
      listeners.delete(socket);
    });
    socket.on("error", () => undefined);
    upgrades.push(request.headers);
    const accept = createHash("sha1")
      .update(`${request.headers["sec-websocket-key"]}258EAFA5-E914-47DA-95CA-C5AB0DC85B11`)
      .digest("base64");
    socket.write(
      "HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\n" +
        `Sec-WebSocket-Accept: ${accept}\r\n\r\n`,
    );
    socket.write(textFrame({ type: "auth_required" }));
    let buffer: Buffer = Buffer.alloc(0);
    socket.on("data", (chunk: Buffer) => {
      buffer = Buffer.concat([buffer, chunk]);
      for (let frame = takeFrame(buffer); frame !== undefined; frame = takeFrame(buffer)) {
        buffer = frame.rest;
        if (frame.opcode === 8) {
          socket.end();
          return;
        }
        const message = JSON.parse(frame.text) as {
          readonly type: string;
          readonly id?: number;
          readonly event_type?: string;
          readonly event_data?: { readonly event_id: string };
          readonly entity_ids?: readonly string[];
        };
        const answer = (result: unknown = null) =>
          socket.write(textFrame({ id: message.id, type: "result", success: true, result }));
        if (message.type === "auth") socket.write(textFrame({ type: "auth_ok" }));
        if (message.type === "fire_event") {
          if (message.event_type === "tapboard_state")
            states.push(message.event_data as unknown as Record<string, unknown>);
          else eventIds.push(message.event_data!.event_id);
          answer();
        }
        if (message.type === "ping") socket.write(textFrame({ id: message.id, type: "pong" }));
        if (message.type === "get_states")
          answer(
            [...entities].map(([id, entity]) => ({
              entity_id: id,
              state: entity.state,
              attributes: attributes(entity),
            })),
          );
        if (message.type === "unsubscribe_events") {
          listeners.delete(socket);
          answer();
        }
        if (message.type === "subscribe_entities") {
          const ids = new Set(message.entity_ids);
          subscriptions.push([...ids]);
          listeners.set(socket, { id: message.id!, ids });
          answer();
          const a = Object.fromEntries(
            [...entities]
              .filter(([id]) => ids.has(id))
              .map(([id, entity]) => [id, { s: entity.state, a: attributes(entity) }]),
          );
          socket.write(textFrame({ id: message.id, type: "event", event: { a } }));
        }
      }
    });
  });
  await new Promise<void>((resolve) => server.listen(port, "127.0.0.1", resolve));
  return {
    baseUrl: `http://127.0.0.1:${(server.address() as AddressInfo).port}`,
    upgrades,
    eventIds,
    states,
    subscriptions,
    set: (id, entity) => {
      const known = entities.has(id);
      if (entity === null) entities.delete(id);
      else entities.set(id, entity);
      const event =
        entity === null
          ? { r: [id] }
          : known
            ? { c: { [id]: { "+": { s: entity.state } } } }
            : { a: { [id]: { s: entity.state, a: attributes(entity) } } };
      for (const [socket, listener] of listeners)
        if (listener.ids.has(id))
          socket.write(textFrame({ id: listener.id, type: "event", event }));
    },
    drop: () => {
      for (const socket of sockets) socket.destroy();
    },
    close: async () => {
      for (const socket of sockets) socket.destroy();
      await new Promise<void>((resolve) => server.close(() => resolve()));
    },
  };
}
