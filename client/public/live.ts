import type { Bootstrap, PublicPage } from "../../src/shared/web/bootstrap.ts";

const events = [
  "tap.updated",
  "fill.updated",
  "telemetry.updated",
  "health.updated",
  "ondeck.updated",
  "integration_status.updated",
  "display.updated",
  "tap_wars.updated",
] as const;

export type LiveEventName = (typeof events)[number] | "resync";

export function connectPublic(
  bootstrap: Omit<Bootstrap<PublicPage>, "data">,
  receive: (name: LiveEventName, tapId?: string, target?: string) => void,
  setOffline: (value: boolean) => void,
  stale: (workspaceChanged: boolean) => void,
  /** The server is this page's build again, after `stale` stopped the page. */
  restored: () => void,
): () => void {
  let position = bootstrap.livePosition;
  let source: EventSource | undefined;
  let reconnect = 0;
  let silence = 0;
  let isStale = false;

  function lost(): void {
    window.clearTimeout(silence);
    source?.close();
    setOffline(true);
    if (!reconnect) reconnect = window.setTimeout(open, 1500);
  }

  function heard(event: Event): void {
    if (event instanceof MessageEvent && event.lastEventId) position = event.lastEventId;
    window.clearTimeout(silence);
    silence = window.setTimeout(lost, 40_000);
  }

  function open(): void {
    reconnect = 0;
    const stream = new EventSource("/api/public/events?since=" + encodeURIComponent(position));
    source = stream;
    heard(new Event("connecting"));
    stream.addEventListener("error", lost);
    stream.addEventListener("heartbeat", heard);
    stream.addEventListener("hello", (event: MessageEvent<string>) => {
      heard(event);
      const hello = JSON.parse(event.data) as Pick<Bootstrap<PublicPage>, "buildId" | "workspace">;
      if (hello.workspace !== bootstrap.workspace || hello.buildId !== bootstrap.buildId) {
        // A reload soon after the last one is refused, so this asks again when it reconnects.
        lost();
        isStale = true;
        stale(hello.workspace !== bootstrap.workspace);
        return;
      }
      setOffline(false);
      if (isStale) restored();
      isStale = false;
    });
    for (const name of [...events, "resync"] as const) {
      stream.addEventListener(name, (event: MessageEvent<string>) => {
        heard(event);
        const { tapId, target } = JSON.parse(event.data) as {
          readonly tapId?: string;
          readonly target?: string;
        };
        receive(name, tapId, target);
      });
    }
  }

  window.addEventListener("offline", lost);
  open();
  return () => {
    window.removeEventListener("offline", lost);
    window.clearTimeout(reconnect);
    window.clearTimeout(silence);
    source?.close();
  };
}
