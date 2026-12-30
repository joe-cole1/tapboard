import type { StoryResponse } from "../../src/shared/web/bootstrap.ts";
import type { PublicDashboardView, PublicTapCardView } from "../../src/shared/web/dashboard.ts";
import type { LiveEventName } from "./live.ts";

export function postForm(path: string, fields: Record<string, string>): Promise<Response> {
  return fetch(path, {
    method: "POST",
    headers: {
      accept: "application/json",
      "content-type": "application/x-www-form-urlencoded; charset=utf-8",
    },
    body: new URLSearchParams(fields).toString(),
  });
}

export async function requestJson<T>(path: string, signal: AbortSignal): Promise<T> {
  const response = await fetch(path, {
    headers: { accept: "application/json" },
    signal,
    cache: "no-store",
  });
  if (!response.ok) throw new Error("Tapboard request failed");
  return (await response.json()) as T;
}

export type Changes = ReadonlyMap<string, LiveEventName>;

async function item<T>(path: string, signal: AbortSignal): Promise<T | null> {
  const response = await fetch(path, { signal, cache: "no-store" });
  if (response.status === 404) return null;
  if (!response.ok) throw new Error("Tapboard item request failed");
  return (await response.json()) as T;
}

export function story(tapId: string, signal: AbortSignal): Promise<StoryResponse | null> {
  return item("/api/public/taps/" + encodeURIComponent(tapId) + "/story", signal);
}

export async function refreshDashboard(
  dashboard: PublicDashboardView,
  changes: Changes,
  signal: AbortSignal,
): Promise<Partial<PublicDashboardView>> {
  const path = "/api/public/dashboard";
  if (changes.has("resync")) return requestJson(path, signal);
  const displayChanged = changes.has("display.updated");
  const tapIds = [...changes.keys()]
    .filter((key) => key.startsWith("tap:"))
    .map((key) => key.slice(4));
  const [taps, onDeck, sharedDisplay, header, wars] = await Promise.all([
    tapIds.length
      ? Promise.all(
          tapIds.map((id) =>
            item<PublicTapCardView>(path + "/taps/" + encodeURIComponent(id), signal),
          ),
        )
      : null,
    changes.has("ondeck.updated")
      ? requestJson<PublicDashboardView["onDeck"]>(path + "/on-deck", signal)
      : null,
    displayChanged
      ? requestJson<PublicDashboardView["sharedDisplay"]>(path + "/display", signal)
      : null,
    displayChanged || changes.has("integration_status.updated")
      ? requestJson<PublicDashboardView["header"]>(path + "/header", signal)
      : null,
    changes.has("tap_wars.updated")
      ? requestJson<{ tapWars: NonNullable<PublicDashboardView["tapWars"]> | null }>(
          "/api/public/tap-wars",
          signal,
        )
      : null,
  ]);
  return {
    ...(taps
      ? {
          taps: [
            ...dashboard.taps.filter((tap) => !tapIds.includes(tap.id)),
            ...taps.filter((tap) => tap !== null),
          ].sort((left, right) => left.tapNumber - right.tapNumber),
        }
      : {}),
    ...(onDeck ? { onDeck } : {}),
    ...(sharedDisplay ? { sharedDisplay } : {}),
    ...(header ? { header } : {}),
    ...(wars ?? {}),
  };
}
