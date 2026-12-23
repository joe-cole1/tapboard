import { createHash } from "node:crypto";
import { createServer, type IncomingHttpHeaders } from "node:http";
import type { AddressInfo, Socket } from "node:net";

/** A loopback-only Home Assistant WebSocket endpoint that records what it was sent. */
export interface FakeHomeAssistant {
  readonly baseUrl: string;
  /** Request headers of each WebSocket upgrade, in order. */
  readonly upgrades: IncomingHttpHeaders[];
  /** `event_data.event_id` of each fired event, in order. */
  readonly eventIds: string[];
  close(): Promise<void>;
}

function textFrame(value: unknown): Buffer {
  const payload = Buffer.from(JSON.stringify(value), "utf8");
  if (payload.length > 125) throw new Error("The fake server only sends short frames");
  return Buffer.concat([Buffer.from([0x81, payload.length]), payload]);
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

export async function startFakeHomeAssistant(): Promise<FakeHomeAssistant> {
  const upgrades: IncomingHttpHeaders[] = [];
  const eventIds: string[] = [];
  const sockets = new Set<Socket>();
  const server = createServer();
  server.on("upgrade", (request, stream) => {
    const socket = stream as Socket;
    sockets.add(socket);
    socket.on("close", () => sockets.delete(socket));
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
          readonly event_data?: { readonly event_id: string };
        };
        if (message.type === "auth") socket.write(textFrame({ type: "auth_ok" }));
        if (message.type === "fire_event") {
          eventIds.push(message.event_data!.event_id);
          socket.write(textFrame({ id: message.id, type: "result", success: true }));
        }
      }
    });
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  return {
    baseUrl: `http://127.0.0.1:${(server.address() as AddressInfo).port}`,
    upgrades,
    eventIds,
    close: async () => {
      for (const socket of sockets) socket.destroy();
      await new Promise<void>((resolve) => server.close(() => resolve()));
    },
  };
}
