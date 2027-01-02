import { parseCanonicalOrigin } from "../../../infrastructure/http/security/origin.ts";
import { wholePoint } from "../../../shared/judging/scoring.ts";
import { TASTING_AXES } from "../../../shared/story/flavor/recipe-flavor.ts";
import { resultSteps, resultWords } from "../../../shared/tasting-parties/answers.ts";
import { axes, otherAxes } from "../../../shared/tasting/answers.ts";
import { rejectUnknownKeys, requireUuid, validationError } from "../../../shared/validation.ts";
import type {
  CheckedBeer,
  TastingChoice,
  TastingHostView,
  TastingScreenView,
  TastingSetting,
  TastingStartView,
} from "../../../shared/web/admin-parties.ts";
import type { BeerResult } from "../../judging/party-service.ts";
import { drinkGlass } from "../../story/vessels.ts";
import type { TastingSettings } from "../../tasting-parties/repository.ts";
import type { WebRouteDependencies } from "../contracts.ts";
import { captureSnapshot } from "../judging-view.ts";
import { beverageStyle, comparisonBars, drinkFacts } from "../tasting-party-view.ts";
import { groupBadge, guestLink, guestRetention, isOn, partyPath } from "./party-lists.ts";
import { timestampLabel } from "./presentation.ts";

type Form = Readonly<Record<string, string>>;

const MAX_BEERS = 12;

/** What each field of the host's settings changes. */
const SETTINGS: Readonly<Record<TastingSetting, keyof TastingSettings>> = {
  identity: "showBeer",
  group: "showGroupImmediately",
  bjcp: "showStyle",
  predictions: "showPredictions",
  public: "isPublic",
};
const fields = Object.keys(SETTINGS) as TastingSetting[];

export const groupName = (beers: number) => `Tasting with ${beers} beers`;
const counted = (count: number, one: string) => `${count} ${count === 1 ? one : `${one}s`}`;

/** The host's side of a tasting with one or several beers. */
export function groupTastings(d: WebRouteDependencies) {
  const casual = d.tastingPartyService;
  const judging = d.partyJudgingService;
  const timeZone = () => d.displayService.getSettings().timeZone;
  const glassOf = (beverageId: string) =>
    drinkGlass(d.beverageService.getBeverage(beverageId).effectivePresentation);

  function start(): TastingStartView {
    const inKegs = new Set(
      d.fillService.listFills().flatMap((fill) => (fill.endedAt ? [] : [fill.beverageId])),
    );
    const choices = d.beverageService
      .listBeverages()
      .flatMap(({ beverage: { id }, effectivePresentation }): TastingChoice[] => {
        const { name, style, abv } = effectivePresentation;
        const common = {
          beverageId: id,
          name,
          style,
          abv: abv === null ? null : `${abv}%`,
          glass: drinkGlass(effectivePresentation),
        };
        const servings = casual.servings(id);
        if (servings.length > 0)
          return servings.map(({ fillId, tapNumber, openPartyId, mystery }) => ({
            ...common,
            key: `${id}:${fillId}`,
            where: `Tap ${tapNumber}`,
            tap: tapNumber,
            openHref: openPartyId && partyPath(openPartyId),
            isMystery: mystery === 1,
          }));
        const open = casual.openOffTapParty(id);
        return [
          {
            ...common,
            key: id,
            where: inKegs.has(id) ? "In a keg" : "No keg",
            tap: null,
            openHref: open ? partyPath(open) : null,
            isMystery: false,
          },
        ];
      });
    return {
      kind: "start",
      documentTitle: "Start tasting · Tastings",
      hasAddress: !!parseCanonicalOrigin(d.canonicalOrigin),
      retentionDays: judging.defaults(),
      choices: choices.sort(
        (a, b) => (a.tap ?? Infinity) - (b.tap ?? Infinity) || a.name.localeCompare(b.name),
      ),
    };
  }

  function begin(form: Form) {
    rejectUnknownKeys(form, ["_csrf", "id", "beers", "retention", "retentionDays", ...fields]);
    const chosen = [...new Set((form.beers ?? "").split(",").filter(Boolean))];
    if (chosen.length === 0) throw validationError("beers", "Choose at least one beverage.");
    if (chosen.length > MAX_BEERS)
      throw validationError("beers", `Choose at most ${MAX_BEERS} beverages.`);
    const at = new Date().toISOString();
    const beers = chosen.map((key) => {
      const [beverage, fill] = key.split(":");
      const beverageId = requireUuid(beverage, "beverage");
      const fillId = fill === undefined ? null : requireUuid(fill, "keg");
      const isMystery = casual
        .servings(beverageId)
        .some((serving) => serving.fillId === fillId && serving.mystery === 1);
      const snapshot = captureSnapshot(d, beverageId, fillId, null, at, false, isMystery);
      return { beverageId, fillId, snapshot };
    });
    const id = judging.startTasting(
      requireUuid(form.id, "party"),
      beers,
      {
        showBeer: isOn(form, "identity"),
        showGroupImmediately: isOn(form, "group"),
        showStyle: isOn(form, "bjcp"),
        showPredictions: isOn(form, "predictions"),
        isPublic: isOn(form, "public"),
      },
      guestRetention(form, judging.defaults()),
    );
    return { path: partyPath(id), notice: "The tasting is open." };
  }

  type Tasting = ReturnType<typeof judging.tasting>;
  type Beer = Tasting["beers"][number];

  function checkedBeer({ party, name, count }: Beer): CheckedBeer {
    const { decision, totals, endedAt, position } = party;
    const latest = decision ? undefined : d.tastingService.latestPublic(party.beverageId);
    const { words, none } = totals ? resultWords(totals) : { words: [], none: false };
    const outcome = {
      approved: "Saved.",
      rejected: "Left out, so nothing was saved for this beer.",
      expired: "The answers expired after 30 days, before the result was saved.",
    };
    return {
      position,
      name,
      glass: glassOf(party.beverageId),
      count,
      outcome: decision && {
        text: outcome[decision],
        href:
          decision === "approved" && party.tastingId
            ? `/admin/beverages/${party.beverageId}/tastings/${party.tastingId}`
            : null,
      },
      bars: (party.beer ? axes : otherAxes).map((key) => {
        const counts = totals?.bars[key] ?? [];
        const result = resultSteps(counts);
        return {
          key,
          ...TASTING_AXES[key],
          counts,
          steps: result?.steps ?? [],
          step: totals?.approvedStops?.[key] ?? result?.suggested ?? null,
        };
      }),
      words,
      isWordless: none,
      newerTasting: latest && endedAt && latest.tastedAt > endedAt ? latest.id : null,
      canBeGreen: party.beer,
    };
  }

  /** Why a beer isn't what the settings say. */
  function noteOf({ party, isMystery, hidesFlavor }: Beer, isTastingOpen: boolean): string | null {
    if (party.endedAt) return isTastingOpen ? "Closed, because its keg was taken off tap." : null;
    if (!isMystery) return null;
    return hidesFlavor
      ? "Mystery hides its name, and the group’s answers until it is revealed."
      : "Mystery hides its name.";
  }

  function host(id: string): TastingHostView {
    const tasting = judging.tasting(id);
    const { beers, guests, settings, open, count, version } = tasting;
    const only = beers.length === 1 ? beers[0]! : null;
    const title = only ? only.name : groupName(beers.length);
    const canSave = !open && beers.some(({ party, count }) => !party.decision && count > 0);
    return {
      kind: "tasting",
      documentTitle: `${canSave ? "Check the result" : title} · Tastings`,
      title,
      started: timestampLabel(tasting.startedAt, timeZone()),
      badge: groupBadge(
        beers.map(({ party, count }) => ({
          endedAt: party.endedAt,
          decision: party.decision,
          casualCount: count,
        })),
      ),
      status: { open, count, version },
      guests,
      beers: beers.map((beer) => ({
        position: beer.party.position,
        name: beer.name,
        glass: glassOf(beer.party.beverageId),
        count: beer.count,
        note: noteOf(beer, open),
      })),
      hasBeer: beers.some(({ party }) => party.beer),
      guest: guestLink(d, open && !tasting.isRevoked ? tasting.linkCode : null),
      accessHref: `${partyPath(id)}/judging`,
      settings: {
        identity: settings.showBeer,
        group: settings.showGroupImmediately,
        bjcp: settings.showStyle,
        predictions: settings.showPredictions,
        public: settings.isPublic,
      },
      check: open ? null : { canSave, beers: beers.map(checkedBeer) },
    };
  }

  function change(id: string, form: Form): void {
    rejectUnknownKeys(form, ["_csrf", ...fields]);
    judging.changeTasting(
      id,
      Object.fromEntries(
        fields.flatMap((field) =>
          form[field] === undefined ? [] : [[SETTINGS[field], isOn(form, field)]],
        ),
      ),
    );
  }

  /** Each beer's fields start with its number, such as `2.left` or `2.body`. */
  function save(id: string, form: Form): void {
    const { beers } = judging.tasting(id);
    const results = new Map<string, BeerResult>();
    const known = ["_csrf", "expectedVersion"];
    for (const { party } of beers) {
      const field = (name: string) => `${party.position}.${name}`;
      known.push(...["left", "green", "newer", ...axes].map(field));
      const newer = form[field("newer")];
      results.set(party.id, {
        isLeftOut: isOn(form, field("left")),
        stillGreen: isOn(form, field("green")),
        newer: newer === undefined ? undefined : requireUuid(newer, "newer tasting"),
        ties: Object.fromEntries(
          axes.flatMap((axis) => {
            const step = form[field(axis)];
            return step === undefined ? [] : [[axis, step]];
          }),
        ),
      });
    }
    rejectUnknownKeys(form, known);
    judging.saveTasting(
      id,
      results,
      wholePoint(form.expectedVersion, Number.MAX_SAFE_INTEGER, "expectedVersion"),
    );
  }

  function screen(id: string, position: number | null): TastingScreenView {
    const view = judging.tastingScreen(id, position);
    const { beer, beers, group, open } = view;
    const nameOf = (shown: typeof beer) => shown.name ?? `Beer ${shown.position}`;
    const drinkOf = ({ beverageId }: typeof beer) =>
      beverageId === null ? null : d.storyService.getPartyDrink({ beverageId });
    const drink = drinkOf(beer);
    const style = beverageStyle(d, beer.styleOf);
    const title = nameOf(beer);
    return {
      kind: "tasting",
      documentTitle: title,
      backHref: partyPath(id),
      title,
      facts: [drink && drinkFacts(drink), counted(beer.count, "answer")]
        .filter(Boolean)
        .join(" · "),
      glass: drink?.glass ?? null,
      position: beer.position,
      beers: beers.map((shown) => ({
        position: shown.position,
        name: shown.name,
        glass: drinkOf(shown)?.glass ?? null,
        count: shown.count,
      })),
      join: guestLink(d, open ? view.linkCode : null),
      settings: open ? { group: view.isLive } : null,
      comparison: {
        bars: comparisonBars(beer.axes, null, group, style),
        words: null,
        group,
        approved: beer.isSaved,
      },
      message: group
        ? null
        : !beer.hasFlavor
          ? "Mystery hides what this beer tastes like."
          : beer.count === 0
            ? open
              ? "Nobody has answered yet."
              : "Nobody answered."
            : open
              ? "The result shows after the tasting."
              : beer.isDropped
                ? "No result was saved for this beer."
                : "The host is checking the result.",
      style: style ? { name: style.name, source: style.source } : null,
    };
  }

  return { start, begin, host, change, save, screen };
}
