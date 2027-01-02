import { useEffect, useState } from "preact/hooks";
import type { ScaleReadout } from "../../src/shared/web/admin-taps.ts";
import { Badge } from "./forms.tsx";
import type { AdminClient } from "./session.ts";

const RECONNECT_MS = 1_500;
/** The server sends a reading every second, so a quiet stream is a lost one. */
const SILENCE_MS = 10_000;

/**
 * What a scale shows, second by second, while `selection` names one. Null while the connection to
 * it is lost. `refresh` reads the page again once the server no longer offers this scale.
 */
export function useScaleReading({
  api,
  refresh,
  selection,
  first,
}: {
  api: AdminClient;
  refresh: () => void;
  selection: Readonly<Record<string, string>> | null;
  /** What the page itself was read with. */
  first: ScaleReadout | null;
}): { reading: ScaleReadout | null; isLost: boolean } {
  const query =
    selection === null
      ? null
      : new URLSearchParams({ ...selection, workspace: api.workspace.value }).toString();
  const [tick, setTick] = useState<{ query: string; reading: ScaleReadout | null }>();
  const [isLost, setIsLost] = useState(false);
  const [connection, setConnection] = useState(0);

  useEffect(() => {
    if (query === null) return;
    const stream = new EventSource("/api/admin/scales/events?" + query);
    let timer = 0;
    let closed = false;
    const close = () => {
      closed = true;
      window.clearTimeout(timer);
      stream.close();
    };
    // A refused or silent stream never comes back by itself, so open another one.
    const reconnect = () => {
      if (closed) return;
      window.clearTimeout(timer);
      stream.close();
      setIsLost(true);
      void api
        .validateStreamSession()
        .catch(() => undefined)
        .finally(() => {
          if (!closed)
            timer = window.setTimeout(() => setConnection((count) => count + 1), RECONNECT_MS);
        });
    };
    const heard = () => {
      window.clearTimeout(timer);
      timer = window.setTimeout(reconnect, SILENCE_MS);
    };
    heard();
    const resume = (event: PageTransitionEvent) => {
      if (event.persisted) refresh();
    };
    stream.addEventListener("scale.reading", (event: MessageEvent<string>) => {
      if (closed) return;
      heard();
      const { reading } = JSON.parse(event.data) as { reading: ScaleReadout | null };
      setTick({ query, reading });
      setIsLost(false);
      if (reading === null) {
        close();
        refresh();
      }
    });
    stream.addEventListener("error", reconnect);
    window.addEventListener("pagehide", close);
    window.addEventListener("pageshow", resume);
    return () => {
      close();
      window.removeEventListener("pagehide", close);
      window.removeEventListener("pageshow", resume);
    };
  }, [api, query, connection]);

  const latest = tick !== undefined && tick.query === query ? tick.reading : first;
  return { reading: isLost ? null : latest, isLost };
}

export function ScaleReading({
  reading,
  isLost,
}: {
  reading: ScaleReadout | null;
  isLost: boolean;
}) {
  return (
    <div id="scale-reading" data-live-reading>
      <p class="scale-reading__weight">{reading?.weight ?? "—"}</p>
      <p class="status-line">
        <span role="status">
          <Badge
            badge={
              reading
                ? { label: reading.state, tone: reading.tone }
                : { label: isLost ? "Reconnecting to the scale…" : "No reading", tone: "warning" }
            }
          />
        </span>
        {reading?.detail && <span>{reading.detail}</span>}
      </p>
    </div>
  );
}
