import {
  LiveStateQueue,
  type LiveStateItem,
  type LiveStateReader,
} from "../outbound/live-state.ts";
import { DEFAULT_LIVE_STATE } from "../outbound/outbound-validation.ts";
import type { SimulationMessageView } from "./ui-types.ts";

/**
 * Live state in the sample workspace: the same messages at the same moments as for a real
 * connection, but they stay in memory. The sample workspace has no destination and no transport.
 */
export class SimulationLiveState {
  readonly #queue: LiveStateQueue;
  readonly #messages = new Map<string, LiveStateItem["message"]>();

  constructor(reader: LiveStateReader, equipmentIds: readonly string[]) {
    this.#queue = new LiveStateQueue(reader, {
      filter: { tapIds: null, equipmentIds: null, minSeverity: null },
      showMysteryNames: false,
      liveState: { ...DEFAULT_LIVE_STATE, equipmentIds },
    });
  }

  tapChanged(id: string): void {
    this.#queue.tapChanged(id);
  }

  sendDue(nowMs: number): void {
    for (let item = this.#queue.next(nowMs); item; item = this.#queue.next(nowMs)) {
      this.#messages.set(item.key, item.message);
      this.#queue.arrived(item, nowMs);
    }
  }

  messages(): readonly SimulationMessageView[] {
    return [...this.#messages].map(([key, message]) => ({
      key,
      label: message.target === "tap" ? `Tap ${message.tap.number}` : message.equipment.name,
      json: JSON.stringify(message, null, 2),
    }));
  }
}
