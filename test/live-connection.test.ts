import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";
import { runInNewContext } from "node:vm";

/** public/js/sse.js with a fake clock, fake streams and the page's Offline element. */
async function liveConnection(renderedAt?: string) {
  let now = 0;
  let nextTimer = 0;
  const timers = new Map<number, { at: number; callback: () => void }>();
  const streams: FakeStream[] = [];
  const windowListeners = new Map<string, () => void>();
  const status = { textContent: "" };
  const events: string[] = [];
  let reconnects = 0;

  class FakeStream {
    readonly listeners = new Map<string, (event: unknown) => void>();
    closed = false;
    readonly path: string;
    constructor(path: string) {
      this.path = path;
      streams.push(this);
    }
    addEventListener(name: string, listener: (event: unknown) => void) {
      this.listeners.set(name, listener);
    }
    close() {
      this.closed = true;
    }
    emit(name: string) {
      this.listeners.get(name)?.({ data: "{}" });
    }
  }

  const source = await readFile(new URL("../public/js/sse.js", import.meta.url), "utf8");
  const connect = runInNewContext(`${source.replace("export function", "function")}; connect`, {
    EventSource: FakeStream,
    document: {
      querySelector: (selector: string) => (selector === "[data-offline-status]" ? status : null),
    },
    window: {
      setTimeout(callback: () => void, delay: number) {
        timers.set(++nextTimer, { at: now + delay, callback });
        return nextTimer;
      },
      clearTimeout: (timer: number) => timers.delete(timer),
      addEventListener: (name: string, listener: () => void) => windowListeners.set(name, listener),
      removeEventListener: (name: string) => windowListeners.delete(name),
    },
  }) as (
    path: string,
    onEvent: (name: string) => void,
    onReconnect: () => void,
    renderedAt?: string,
  ) => () => void;
  const stop = connect(
    "/api/public/events",
    (name) => events.push(name),
    () => void (reconnects += 1),
    renderedAt,
  );
  return {
    streams,
    events,
    stop,
    timers,
    get current() {
      return streams.at(-1)!;
    },
    get offline() {
      return status.textContent === "Offline";
    },
    get reconnects() {
      return reconnects;
    },
    get status() {
      return status.textContent;
    },
    browserOffline: () => windowListeners.get("offline")?.(),
    advance(ms: number) {
      const end = now + ms;
      for (;;) {
        const due = [...timers].filter(([, timer]) => timer.at <= end);
        const next = due.sort(([, left], [, right]) => left.at - right.at)[0];
        if (next === undefined) break;
        timers.delete(next[0]);
        now = next[1].at;
        next[1].callback();
      }
      now = end;
    },
  };
}

void test("a dropped live connection shows Offline until a new stream opens", async () => {
  const live = await liveConnection();
  live.current.emit("open");
  assert.equal(live.status, "");

  live.current.emit("error");
  assert.equal(live.status, "Offline");
  assert.equal(live.current.closed, true);

  // Failed attempts keep it, and each one waits before the next.
  live.advance(1_500);
  assert.equal(live.streams.length, 2);
  live.current.emit("error");
  live.advance(1_500);
  assert.equal(live.streams.length, 3);
  assert.equal(live.offline, true);

  live.current.emit("open");
  assert.equal(live.status, "");
  assert.equal(live.reconnects, 1);
});

void test("a stream that never opens shows Offline", async () => {
  const live = await liveConnection();
  live.current.emit("error");
  assert.equal(live.offline, true);
});

void test("silence counts as a lost connection, and heartbeats keep it alive", async () => {
  const live = await liveConnection();
  live.current.emit("open");
  for (let beat = 0; beat < 10; beat += 1) {
    live.advance(15_000);
    live.current.emit("heartbeat");
  }
  assert.equal(live.offline, false);
  assert.equal(live.streams.length, 1);
  assert.deepEqual(live.events, [], "a heartbeat is not an update");

  live.advance(39_000);
  assert.equal(live.offline, false);
  live.advance(1_000);
  assert.equal(live.offline, true);
  assert.equal(live.streams[0]!.closed, true);
  live.advance(1_500);
  assert.equal(live.streams.length, 2);
  live.current.emit("open");
  assert.equal(live.offline, false);
  assert.equal(live.reconnects, 1);
});

void test("the browser losing its network shows Offline at once", async () => {
  const live = await liveConnection();
  live.current.emit("open");
  live.browserOffline();
  assert.equal(live.offline, true);
  live.advance(1_500);
  live.current.emit("open");
  assert.equal(live.offline, false);
});

void test("a stopped connection leaves no timer and no listener behind", async () => {
  const live = await liveConnection();
  live.current.emit("open");
  live.stop();
  assert.equal(live.timers.size, 0);
  live.browserOffline();
  assert.equal(live.offline, false);
  assert.equal(live.streams.length, 1);
});

void test("a page says how current it is on its first connection only", async () => {
  const live = await liveConnection("run-7");
  assert.equal(live.current.path, "/api/public/events?since=run-7");
  live.current.emit("open");
  assert.equal(live.reconnects, 0, "nothing was missed, so nothing is fetched again");
  live.current.emit("tap.updated");
  assert.deepEqual(live.events, ["tap.updated"]);

  // A reconnect fetches everything, so the old number says nothing any more.
  live.current.emit("error");
  live.advance(1_500);
  assert.equal(live.current.path, "/api/public/events");
  live.current.emit("open");
  assert.equal(live.reconnects, 1);
});

void test("a page the server can't place is refreshed once", async () => {
  const live = await liveConnection("another-run-7");
  live.current.emit("open");
  live.current.emit("resync");
  assert.equal(live.reconnects, 1);
  assert.deepEqual(live.events, [], "it is not an update of one thing");
});

void test("an open Story page notices that its reading has gone old", async () => {
  const source = await readFile(new URL("../public/js/story.js", import.meta.url), "utf8");
  const shown = { textContent: "", hidden: true };
  let answer: string | null = null;
  let reachable = true;
  let reloads = 0;
  const intervals: { callback: () => Promise<void>; delay: number }[] = [];
  runInNewContext(source.replace(/^import .*$/gmu, ""), {
    connect: () => undefined,
    document: {
      querySelector: (selector: string) =>
        selector === "[data-story]"
          ? { dataset: { tapId: "tap 1", ssePath: "/api/admin/events" } }
          : selector === "[data-story-status]"
            ? shown
            : null,
    },
    window: {
      location: { reload: () => (reloads += 1) },
      setInterval: (callback: () => Promise<void>, delay: number) =>
        intervals.push({ callback, delay }),
    },
    fetch: (path: string) => {
      assert.equal(path, "/api/public/taps/tap%201/story");
      return reachable
        ? Promise.resolve({
            ok: true,
            json: () => Promise.resolve({ currentFill: { statusMessage: answer } }),
          })
        : Promise.reject(new Error("offline"));
    },
  });
  assert.equal(intervals.length, 1);
  assert.equal(intervals[0]!.delay, 60_000);
  const minute = () => intervals[0]!.callback();

  await minute();
  assert.equal(reloads, 0);
  // A reload while the server is away would replace the page with a browser error.
  reachable = false;
  await minute();
  assert.equal(reloads, 0);
  // The server leaves the forecast out of the page once the reading is old.
  reachable = true;
  answer = "Last reading 5 minutes ago";
  await minute();
  assert.equal(reloads, 1);
  // From then on only the age changes.
  shown.textContent = answer;
  answer = "Last reading 6 minutes ago";
  await minute();
  assert.equal(reloads, 1);
  assert.equal(shown.textContent, "Last reading 6 minutes ago");
});
