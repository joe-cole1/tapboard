import type { MysteryTapsView } from "../../../shared/web/admin-tap-wars.ts";
import type { WebRouteDependencies } from "../contracts.ts";
import { registerAdminGet } from "./http.ts";
import { sendAdminShell } from "./shell.ts";
import { registerView } from "./views.ts";

const WHERE = { on_tap: "On Tap", on_deck: "On Deck", available: "Available" } as const;

/** Every Filled Keg in use, by how soon guests meet it. Each one saves at its own Keg Room action. */
export function registerMysteryTaps(dependencies: WebRouteDependencies): void {
  const { fillService, tapService } = dependencies;
  registerAdminGet(dependencies, "/admin/mystery-taps", (_request, response) =>
    sendAdminShell(dependencies, response),
  );
  registerView(dependencies, "/api/admin/mystery-taps/view", (): MysteryTapsView => {
    const taps = new Map(
      tapService
        .listTaps()
        .flatMap((tap) => (tap.activeAssignment ? [[tap.activeAssignment.fillId, tap]] : [])),
    );
    const states = Object.keys(WHERE);
    const kegs = fillService
      .listFills()
      .flatMap((fill) =>
        fill.state === "ended" ? [] : [{ fill, state: fill.state, tap: taps.get(fill.id) }],
      )
      .sort(
        (left, right) =>
          states.indexOf(left.state) - states.indexOf(right.state) ||
          (left.tap?.tapNumber ?? 0) - (right.tap?.tapNumber ?? 0) ||
          (left.fill.onDeckOrder ?? 0) - (right.fill.onDeckOrder ?? 0),
      )
      .map(({ fill, state, tap }) => {
        const mystery = tapService.getFillMystery(fill.id).enabled;
        return {
          id: fill.id,
          name: `${fill.beverageName} — Keg ${fill.kegNumber}`,
          href: `/admin/keg-room/fills/${fill.id}`,
          where: tap === undefined ? WHERE[state] : `Tap ${tap.tapNumber}`,
          guestsSee:
            state === "available"
              ? "Nothing yet"
              : !mystery
                ? fill.beverageName
                : state === "on_tap"
                  ? "Mystery Tap"
                  : "Mystery beer",
          mystery,
          updatedAt: fill.updatedAt,
          revealHref: mystery && tap !== undefined ? `/admin/taps/${tap.id}#mystery-heading` : null,
        };
      });
    return { mysteryCount: kegs.filter(({ mystery }) => mystery).length, kegs };
  });
}
