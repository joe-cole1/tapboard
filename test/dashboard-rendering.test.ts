import assert from "node:assert/strict";
import test from "node:test";

import type { PublicDashboardView, PublicTapCardView } from "../src/features/dashboard/types.ts";
import type { PublicTapWarView } from "../src/features/tap-wars/types.ts";
import { displayThemeColors, type ThemeColor } from "../src/features/display/palette.ts";

const hostile = '<script>alert(1)</script>" onmouseover="alert(2)';

function tap(id: number, enabled = true): PublicTapCardView & { readonly enabled?: boolean } {
  return {
    id: `00000000-0000-4000-8000-${String(id).padStart(12, "0")}`,
    tapNumber: id,
    tapName: id === 1 ? hostile : `Tap ${id}`,
    graphicId: "pint_glass",
    displayColor: "#D97706",
    beverageName: id === 2 ? null : `Beverage ${id}`,
    style: id % 2 === 0 ? null : "Pale Ale",
    abv: id % 2 === 0 ? null : 5.2,
    metrics: id % 2 === 0 ? [] : [{ key: "abv", label: "ABV", value: "5.2%" }],
    description: id === 3 ? hostile : null,
    storyPath: id === 1 ? `/taps/${id}/story` : null,
    ...(id === 1 ? { accessibleLabel: `Tap ${id}, Beverage ${id}` } : {}),
    ...(id === 2 ? { title: "Empty Tap", accessibleLabel: `Tap ${id}, Empty Tap` } : {}),
    fillId: null,
    fillPercent: id === 2 ? null : id * 10,
    remainingVolumeMl: id === 2 ? null : 10_000,
    capacityMl: id === 2 ? null : 19_000,
    servingsRemaining: id === 2 ? null : 28,
    daysRemaining: null,
    estimate: null,
    temperatureC: id === 2 ? null : 4,
    waitingForMeasurement: id === 4,
    pouring: false,
    statusMessage: id === 2 ? "Nothing on this Tap" : id === 4 ? "Waiting for measurement" : null,
    health: "healthy",
    badges: [],
    enabled,
  };
}

/** The dashboard route's view data: the service projection plus the presenter's theme colour. */
function dashboard(
  tapWars: PublicTapWarView | null = null,
): PublicDashboardView & { readonly themeColors: readonly ThemeColor[] } {
  return {
    themeColors: displayThemeColors("modern_dark"),
    sharedDisplay: {
      revision: 1,
      tapboardName: hostile,
      theme: "modern_dark",
      font: "system",
      accent: "amber",
      unitSystem: "us",
      showServingTemperature: true,
      layoutMode: "scroll",
      remainingMode: "percent",
    },
    header: {
      tapboardName: hostile,
      connectivity: "healthy",
      connectivityLabel: "Connected",
    },
    taps: [tap(6), tap(1), tap(4), tap(2), tap(5), tap(3)].sort(
      (left, right) => left.tapNumber - right.tapNumber,
    ),
    onDeck: {
      items: [{ fillId: tap(9).id, name: hostile, style: "Porter" }],
      brewing: [{ label: "Fermenting", items: [{ name: hostile, style: hostile, days: "1 day" }] }],
    },
    tapWars,
    ssePath: "/api/public/events",
  };
}

void test("public dashboard DTO contains no privileged integration or telemetry shape", () => {
  const serialized = JSON.stringify(dashboard());
  for (const forbidden of [
    "apiKey",
    "secret",
    "sessionId",
    "actorId",
    "sourceId",
    "measurementId",
    "rawPayload",
    "maintenanceNotes",
    "brewfatherSnapshot",
    "mystery",
  ]) {
    assert.equal(serialized.includes(forbidden), false, forbidden);
  }
});
