import type { CanonicalReading } from "../../shared/telemetry/reading.ts";
import type { MessageField, MessageFields } from "./message.ts";

export const CHANNELS_PER_SOURCE = 200;
export const DISCOVERY_BYTES = 256 * 1024;

export interface ChannelSnapshot {
  readonly channel: string;
  readonly field: MessageField;
  readonly measuredAtMs: number;
  readonly receivedAtMs: number;
  /** Null until a mapping gives the channel a quantity and unit. */
  readonly reading: CanonicalReading | null;
}

interface Entry {
  readonly snapshot: ChannelSnapshot;
  readonly bytes: number;
  readonly message: number;
}

interface Source {
  readonly entries: Map<string, Entry>;
  readonly message: number;
  readonly receivedAtMs: number;
  bytes: number;
}

export class ChannelDiscovery {
  readonly #sources = new Map<string, Source>();
  #bytes = 0;

  capture(
    id: string,
    fields: MessageFields,
    measuredAtMs: number,
    receivedAtMs: number,
    normalized: ReadonlyMap<string, CanonicalReading>,
  ): void {
    const previous = this.#sources.get(id);
    const source: Source = {
      entries: previous?.entries ?? new Map<string, Entry>(),
      message: (previous?.message ?? 0) + 1,
      receivedAtMs,
      bytes: previous?.bytes ?? Buffer.byteLength(id) + 128,
    };
    this.#bytes -= previous?.bytes ?? 0;
    this.#sources.delete(id);
    for (const [channel, field] of fields) {
      const entry = source.entries.get(channel);
      if (entry !== undefined) source.bytes -= entry.bytes;
      source.entries.delete(channel);
      const snapshot = {
        channel,
        field,
        measuredAtMs,
        receivedAtMs,
        reading: normalized.get(channel) ?? null,
      };
      // Account for both UTF-16 strings and the fixed overhead of the maps/objects.
      const bytes = 2 * JSON.stringify(snapshot).length + 256;
      source.entries.set(channel, { snapshot, bytes, message: source.message });
      source.bytes += bytes;
    }
    while (source.entries.size > CHANNELS_PER_SOURCE || source.bytes > DISCOVERY_BYTES) {
      const oldest = source.entries.keys().next().value!;
      source.bytes -= source.entries.get(oldest)!.bytes;
      source.entries.delete(oldest);
    }
    this.#sources.set(id, source);
    this.#bytes += source.bytes;
    for (const [oldest, expired] of this.#sources) {
      if (this.#bytes <= DISCOVERY_BYTES) break;
      this.#bytes -= expired.bytes;
      this.#sources.delete(oldest);
    }
  }

  latest(id: string): readonly ChannelSnapshot[] {
    return [...(this.#sources.get(id)?.entries.values() ?? [])].map(({ snapshot }) => snapshot);
  }

  lastMessage(id: string): { readonly at: string; readonly fields: MessageFields } | undefined {
    const source = this.#sources.get(id);
    if (source === undefined) return undefined;
    return {
      at: new Date(source.receivedAtMs).toISOString(),
      fields: new Map(
        [...source.entries.values()].flatMap(({ snapshot, message }) =>
          message === source.message ? [[snapshot.channel, snapshot.field]] : [],
        ),
      ),
    };
  }
}
