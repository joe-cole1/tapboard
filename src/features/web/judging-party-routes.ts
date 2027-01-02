import { missingJudging } from "../judging/service.ts";
import { LIVE_JUDGING_DISCUSSION } from "../judging/lifecycle.ts";
import { createHash, randomUUID } from "node:crypto";
import type { IncomingMessage, ServerResponse } from "node:http";
import { reportFailure } from "../../infrastructure/diagnostics.ts";
import { ApplicationError } from "../../shared/errors.ts";
import { requireUuid } from "../../shared/validation.ts";
import { fieldErrors, sendJson } from "../../infrastructure/http/error-mapper.ts";
import { clientAddress } from "../../infrastructure/http/security/client-address.ts";
import { parseCookieHeader } from "../../infrastructure/http/security/cookie.ts";
import { validateMutationOrigin } from "../../infrastructure/http/security/origin.ts";
import { displayStylesheetHref } from "../display/palette.ts";
import { entryView } from "../../shared/judging/entry.ts";
import type { PartyJudgingService } from "../judging/party-service.ts";
import { tokenDigest } from "../judging/participants.ts";
import { randomPartyToken, validPartyToken } from "../tasting-parties/service.ts";
import { judgingFormLimits, revisionRequest } from "./admin/judging.ts";
import { requestUrl } from "./admin/context.ts";
import type {
  GuestPage,
  GuestRefusal,
  GuestReply,
  JudgingPage,
  TastingPage,
} from "../../shared/web/party.ts";
import { readGuestForm, registerGuestForm } from "./guest-forms.ts";
import { createPublicShell } from "./shell.ts";
import type { WebRouteDependencies } from "./contracts.ts";
import { printJudging } from "./judging-print.ts";
import { guestResult, judgeEditor } from "./judging-view.ts";
import {
  answerForm,
  beerPosition,
  beverageStyle,
  comparisonBars,
  drinkFacts,
} from "./tasting-party-view.ts";

type Dependencies = Pick<
  WebRouteDependencies,
  | "publicShell"
  | "liveUpdates"
  | "canonicalOrigin"
  | "trustedProxies"
  | "logger"
  | "router"
  | "dashboardService"
  | "displayService"
  | "storyService"
  | "beverageService"
  | "tastingService"
  | "partyJudgingService"
>;
type Guest = ReturnType<PartyJudgingService["guest"]>;
const browserCookie = "tapboard_party_browser";
const sessionCookie = "tapboard_party_session";
const year = 365 * 24 * 60 * 60;
const rootPath = (code: string) => "/party/" + code;

function cookieValues(request: IncomingMessage) {
  try {
    const cookies = parseCookieHeader(request.headers.cookie);
    const browser = cookies.get(browserCookie);
    const credential = cookies.get(sessionCookie);
    return {
      browser: validPartyToken(browser) ? browser : undefined,
      credential: validPartyToken(credential) ? credential : undefined,
    };
  } catch {
    return { browser: undefined, credential: undefined };
  }
}

class PartyLimits {
  readonly #buckets = new Map<string, { count: number; until: number }>();
  #sweepAt = 0;
  consume(key: string, maximum: number, period: number) {
    const now = Date.now();
    if (now >= this.#sweepAt) {
      for (const [name, bucket] of this.#buckets)
        if (bucket.until <= now) this.#buckets.delete(name);
      this.#sweepAt = now + 60_000;
    }
    const previous = this.#buckets.get(key);
    if (previous && previous.until > now) return ++previous.count <= maximum;
    if (this.#buckets.size >= 10_000) return false;
    this.#buckets.set(key, { count: 1, until: now + period });
    return true;
  }
}

export function registerUnifiedParties(d: Dependencies) {
  const service = d.partyJudgingService;
  const shell = d.publicShell ?? createPublicShell(undefined, false, false);
  const limits = new PartyLimits();
  const secure = d.canonicalOrigin?.startsWith("https://") ? "; Secure" : "";

  function cookies(
    response: ServerResponse,
    code: string,
    entries: readonly [string, string, number][],
  ) {
    response.setHeader(
      "set-cookie",
      entries.map(
        ([name, value, age]) =>
          name +
          "=" +
          value +
          "; Path=" +
          rootPath(code) +
          "; HttpOnly; SameSite=Strict; Max-Age=" +
          age +
          secure,
      ),
    );
  }

  function view(
    response: ServerResponse,
    status: number,
    data: Exclude<GuestPage, { page: "party" }>,
    livePosition = d.liveUpdates.position(),
  ) {
    const { theme, accent, font } = d.displayService.getSettings();
    response.setHeader("x-robots-tag", "noindex, nofollow");
    shell.send(response, status, {
      title:
        data.page === "judging"
          ? (data.party.title ?? "Judging") + " · Tapboard"
          : data.page === "tasting"
            ? data.party.title + " · Tapboard"
            : "Private recovery link · Tapboard",
      stylesheet: displayStylesheetHref(theme, accent, font),
      data,
      livePosition,
    });
  }

  const report = (error: unknown, operation: string) =>
    reportFailure(error, { operation, ...(d.logger ? { logger: d.logger } : {}) });

  function reply(response: ServerResponse, status: number, body: GuestReply | GuestRefusal) {
    response.setHeader("x-robots-tag", "noindex, nofollow");
    sendJson(response, status, { ...body });
  }

  const leave = (response: ServerResponse, address: string) =>
    reply(response, 200, { redirect: address });

  function refuse(
    response: ServerResponse,
    status: number,
    code: string,
    message: string,
    retryAfterSeconds?: number,
  ) {
    if (retryAfterSeconds !== undefined)
      response.setHeader("retry-after", String(retryAfterSeconds));
    reply(response, status, {
      error: { code, message, ...(retryAfterSeconds === undefined ? {} : { retryAfterSeconds }) },
    });
  }

  function rate(response: ServerResponse, key: string, maximum: number, period: number) {
    if (limits.consume(key, maximum, period)) return true;
    refuse(
      response,
      429,
      "party.rate_limited",
      "Too many requests. Wait a moment and try again.",
      Math.ceil(period / 1000),
    );
    return false;
  }

  function origin(request: IncomingMessage) {
    if (!validateMutationOrigin(request.headers.origin, d.canonicalOrigin))
      throw new ApplicationError({
        category: "forbidden",
        code: "party.origin",
        clientMessage: "Open the original link and try again.",
      });
  }

  function recoveryView(
    response: ServerResponse,
    code: string,
    recovery: string,
    receipt: number | undefined,
    clearDraft?: string,
    moveDrafts?: { from: string; to: string },
  ) {
    reply(response, 200, {
      page: "recovery",
      party: {
        path: rootPath(code),
        ...(receipt === undefined ? {} : { receipt: String(receipt).padStart(3, "0") }),
        recoveryLink: d.canonicalOrigin + "/party/recover#" + recovery,
        clearDraft,
        moveDrafts,
      },
    });
  }

  const draftScope = (code: string, owner: string | number) => "party:" + code + ":" + owner + ":";
  const deviceOwner = (browser: string) => tokenDigest("draft", browser).slice(0, 20);
  /** The first beer keeps the key from when a tasting had one. */
  const tastingDraft = (scope: string, position: number) =>
    scope + "casual" + (position === 1 ? "" : ":" + position);

  /** The position of a beer in an address or a form, or null for the one that comes next. */
  function tastingPage(
    request: IncomingMessage,
    response: ServerResponse,
    code: string,
    options: {
      /** The beer whose form was sent. */
      position?: number | null;
      credential?: string | undefined;
      isSaved?: boolean;
    } = {},
  ): { readonly page: "tasting"; readonly party: TastingPage } {
    const q = requestUrl(request).searchParams;
    const jar = cookieValues(request);
    const view = service.guestTasting(
      code,
      options.credential ?? jar.credential,
      options.position ?? beerPosition(q.get("beer")),
    );
    // Return before preparing any personal page data for a revoked credential.
    if (view.blocked) return { page: "tasting", party: { title: "Tasting", blocked: true } };
    const browser = jar.browser ?? randomPartyToken();
    if (!jar.browser && view.draftOwner === null)
      cookies(response, code, [[browserCookie, browser, 86_400]]);
    const { beer, answer } = view;
    const path = rootPath(code);
    const here = path + "?beer=" + beer.position;
    const before = draftScope(code, deviceOwner(browser));
    const scope = view.draftOwner === null ? before : draftScope(code, view.draftOwner);
    const isEditing = beer.isOpen && (!answer || (!options.isSaved && q.get("edit") === "1"));
    const drinks = new Map(
      view.beers.flatMap(({ position, beverageId }) => {
        const drink = beverageId && d.storyService.getPartyDrink({ beverageId });
        return drink ? [[position, drink] as const] : [];
      }),
    );
    const drink = drinks.get(beer.position);
    const style = beverageStyle(d, beer.styleOf);
    const party: TastingPage = {
      title: beer.name ?? "Beer " + beer.position,
      path,
      address: here + (isEditing && answer ? "&edit=1" : ""),
      partyScope: "party:" + code + ":",
      beers: view.beers.map(({ position, name, isAnswered, isOpen }) => ({
        position,
        name,
        glass: drinks.get(position)?.glass ?? null,
        isAnswered,
        isOpen,
      })),
      position: beer.position,
      facts: drink ? drinkFacts(drink) : null,
      style: style ? { name: style.name, source: style.source } : null,
      form: isEditing
        ? {
            ...answerForm(beer.axes, answer, view.predictions, style),
            path: path + "/casual",
            draftKey: tastingDraft(scope, beer.position),
            // The device names a first submission, so that it can send it again.
            answerId: "",
          }
        : null,
      comparison:
        answer && !isEditing
          ? {
              bars: comparisonBars(beer.axes, answer, view.group, style),
              words: answer.words,
              group: view.group,
              approved: beer.isSaved,
            }
          : null,
      count: beer.count,
      phase: beer.isSaved
        ? "approved"
        : beer.isDropped
          ? "dropped"
          : beer.isOpen
            ? "voting"
            : "review",
      isLive: view.isLive,
      isKnown: view.draftOwner !== null,
    };
    const isFirst = options.isSaved && !jar.credential;
    return {
      page: "tasting",
      party: {
        ...party,
        version: createHash("sha256")
          .update(JSON.stringify(party))
          .digest("base64url")
          .slice(0, 20),
        ...(options.isSaved
          ? { clearDraft: tastingDraft(isFirst ? before : scope, beer.position) }
          : {}),
        ...(isFirst ? { moveDrafts: { from: before, to: scope } } : {}),
      },
    };
  }

  function guestPage(
    request: IncomingMessage,
    response: ServerResponse,
    code: string,
    guest: Guest,
    options: {
      clearDraft?: string;
      /** The section whose form was just saved. */
      saved?: "casual" | "scoring";
    } = {},
  ): { readonly page: "judging"; readonly party: JudgingPage } {
    // Return before preparing any personal page data for a revoked credential.
    if (guest.blocked) return { page: "judging", party: { blocked: true } };
    const discussion = LIVE_JUDGING_DISCUSSION ? guest.discussion : null;
    const q = requestUrl(request).searchParams;
    const browser = cookieValues(request).browser;
    const jar = browser ?? randomPartyToken();
    if (!browser && !guest.participant && !guest.blocked)
      cookies(response, code, [[browserCookie, jar, 86_400]]);
    const path = rootPath(code);
    const section =
      !guest.entry ||
      (guest.hasCasual &&
        ((options.saved ?? q.get("section")) === "casual" ||
          (!guest.evaluation && guest.scoring !== "open" && guest.casualOpen)))
        ? "casual"
        : "scoring";
    const base =
      code + ":" + (guest.participant?.receipt ?? tokenDigest("draft", jar).slice(0, 20));
    const casualDraftKey = "party:" + base + ":casual";
    const scoreDraftKey =
      "party:" +
      base +
      ":" +
      (guest.entry?.definition ?? "") +
      ":" +
      (discussion?.roundId ?? guest.expectedRevision);
    const editingCasual = guest.casualOpen && (!guest.answer || q.get("edit") === "1");
    const showScoreForm =
      (guest.canScore && (!guest.evaluation || q.get("edit") === "1")) ||
      discussion?.status === "pending";
    const identity = guest.legacyIdentity
      ? { tapId: guest.legacyIdentity.tapId, assignmentId: guest.legacyIdentity.assignmentId }
      : guest.beverageId
        ? { beverageId: guest.beverageId }
        : null;
    const style = beverageStyle(d, guest.styleOf);
    const drink = guest.predictions && identity ? d.storyService.getPartyDrink(identity) : null;
    const facts = drink
      ? [
          drink.style,
          drink.abv === null ? null : drink.abv + "% ABV",
          drink.ibu === null ? null : drink.ibu + " IBU",
        ].filter(Boolean)
      : [];

    const editor =
      guest.entry && judgeEditor(guest.entry, guest.evaluation, guest.revision, guest.mystery);
    const result = guest.result;
    return {
      page: "judging",
      party: {
        path,
        section,
        clearDraft:
          options.clearDraft ??
          (options.saved === "casual" || q.get("saved") === "1"
            ? section === "casual"
              ? casualDraftKey
              : discussion?.status !== "pending"
                ? scoreDraftKey
                : null
            : null),
        title: guest.identity ?? (guest.hasCasual ? "Tasting" : "BJCP judging"),
        partyScope: "party:" + code + ":",
        blocked: guest.blocked,
        receipt: guest.participant && String(guest.participant.receipt).padStart(3, "0"),
        entry: guest.entry && entryView(guest.entry, guest.mystery),
        editor,
        hasSheet: !!guest.evaluation,
        showScoreForm,
        scoring: guest.scoring,
        casualOpen: guest.casualOpen,
        canScore: guest.canScore,
        editingCasual,
        scoreDraftKey,
        allowGuess: guest.mystery,
        setupFields: [
          { key: "operation", value: discussion ? "discussion" : "structured" },
          ...(discussion ? [{ key: "round", value: discussion.roundId }] : []),
        ],
        facts: facts.join(" · "),
        style: style ? { name: style.name, source: style.source } : null,
        casual: guest.hasCasual
          ? {
              ...answerForm(guest.axes, guest.answer?.choices, guest.predictions, style),
              path: path + "/casual",
              draftKey: casualDraftKey,
              answerId: randomUUID(),
            }
          : null,
        comparison: guest.answer
          ? {
              bars: comparisonBars(guest.axes, guest.answer.choices, guest.group, style),
              words: guest.answer.choices.words,
              group: guest.group,
              approved: guest.phase === "approved",
            }
          : null,
        result: result && guestResult(result),
        publicationVersion: guest.publicationVersion,
        notice: q.get("saved") === "1" ? "Your evaluation is saved." : null,
      },
    };
  }

  d.router.get("/party/recover", (_request, response) =>
    view(response, 200, { page: "recovery", party: { landing: true } }),
  );
  registerGuestForm(d, "/party/recover", async (request, response) => {
    try {
      origin(request);
      const key = "recovery:" + clientAddress(request, d.trustedProxies);
      if (!rate(response, key, 40, 60_000)) return;
      const form = await readGuestForm(request, { maxBytes: 512, maxFields: 1 });
      const redeemed = service.redeem(form.recovery ?? "");
      cookies(response, redeemed.code, [[sessionCookie, redeemed.token, year]]);
      leave(response, rootPath(redeemed.code));
    } catch {
      const message = "This recovery link is unavailable. It may have expired or been revoked.";
      refuse(response, 404, "party.recovery_unavailable", message);
    }
  });

  // The legacy routes remain responsible for v1 parties. Specific paths above must win over :code.
  function handle(request: IncomingMessage, response: ServerResponse, code: string) {
    const livePosition = d.liveUpdates.position();
    if (!service.isTasting(code)) {
      const guest = service.guest(code, cookieValues(request).credential);
      return view(response, 200, guestPage(request, response, code, guest), livePosition);
    }
    const page = tastingPage(request, response, code);
    if (request.headers.accept !== "application/json")
      return view(response, 200, page, livePosition);
    // An open page asks every few seconds whether it still shows what is true.
    if (page.party.version && requestUrl(request).searchParams.get("seen") === page.party.version) {
      response.writeHead(204, { "cache-control": "no-store" });
      response.end();
    } else reply(response, 200, page);
  }

  registerGuestForm(d, "/party/:code/casual", async (request, response, { code }) => {
    const value = code!;
    let position: number | null = null;
    try {
      origin(request);
      const jar = cookieValues(request);
      const key = jar.credential
        ? tokenDigest("rate", jar.credential)
        : clientAddress(request, d.trustedProxies);
      if (!rate(response, "casual:" + key, jar.credential ? 35 : 150, 60_000)) return;
      const form = await readGuestForm(request, { maxBytes: 2048, maxFields: 20 });
      const { id, beer, ...answer } = form;
      position = beerPosition(beer);
      const result = service.submitCasual(
        value,
        { ...jar, submissionId: requireUuid(id, "submission") },
        answer,
        position,
      );
      if (!service.isTasting(value)) return saved(request, response, value, result, "casual");
      if (result.sessionToken)
        cookies(response, value, [[sessionCookie, result.sessionToken, year]]);
      const options = { position, credential: result.sessionToken, isSaved: true };
      reply(response, 200, tastingPage(request, response, value, options));
    } catch (error) {
      refused(request, response, value, error, position);
    }
  });

  function draftKey(code: string, request: IncomingMessage, section: string, prior?: Guest) {
    const browser = cookieValues(request).browser;
    if (!browser && !prior?.participant) return undefined;
    const base =
      "party:" +
      code +
      ":" +
      (prior?.participant?.receipt ?? tokenDigest("draft", browser!).slice(0, 20));
    return section === "casual"
      ? base + ":casual"
      : base +
          ":" +
          (prior?.entry?.definition ?? "") +
          ":" +
          (prior?.discussion?.roundId ?? prior?.expectedRevision ?? 0);
  }

  function saved(
    request: IncomingMessage,
    response: ServerResponse,
    code: string,
    result: { participant: { receipt: number }; sessionToken?: string; recovery?: string },
    section: "casual" | "scoring",
    clearDraft?: string,
  ) {
    if (result.sessionToken && result.recovery) {
      cookies(response, code, [[sessionCookie, result.sessionToken, year]]);
      return recoveryView(
        response,
        code,
        result.recovery,
        result.participant.receipt,
        clearDraft ?? draftKey(code, request, section),
        cookieValues(request).browser
          ? {
              from:
                "party:" +
                code +
                ":" +
                tokenDigest("draft", cookieValues(request).browser!).slice(0, 20) +
                ":",
              to: "party:" + code + ":" + result.participant.receipt + ":",
            }
          : undefined,
      );
    }
    const guest = service.guest(code, cookieValues(request).credential);
    const options = { saved: section, ...(clearDraft ? { clearDraft } : {}) };
    reply(response, 200, guestPage(request, response, code, guest, options));
  }

  function refused(
    request: IncomingMessage,
    response: ServerResponse,
    code: string,
    error: unknown,
    position: number | null = null,
  ) {
    if (response.headersSent) return response.destroy();
    if (
      error instanceof Error &&
      "code" in error &&
      typeof error.code === "string" &&
      error.code.startsWith("SQLITE_BUSY")
    ) {
      response.setHeader("retry-after", "2");
      return refuse(
        response,
        503,
        "sqlite.busy",
        "The database is busy. Your local draft was kept. Go back and try again.",
      );
    }
    const failure = report(error, "tasting_party.guest");
    let current: GuestPage | undefined;
    try {
      // The page that sent the form still has what was typed, so only its new state goes back.
      current = service.isTasting(code)
        ? tastingPage(request, response, code, { position })
        : guestPage(request, response, code, service.guest(code, cookieValues(request).credential));
    } catch {
      /* Use a generic response. */
    }
    const message = failure.code.startsWith("sqlite.")
      ? "The database is busy. Retry your submission."
      : error instanceof ApplicationError
        ? error.clientMessage
        : "This could not be saved. Try again.";
    if (!current) return refuse(response, failure.status, failure.code, message);
    const fields = fieldErrors(error, { code: failure.code, message });
    reply(response, failure.status, {
      error: { code: failure.code, message, ...(fields ? { fields } : {}), current },
    });
  }

  registerGuestForm(d, "/party/:code/scoring", async (request, response, { code }) => {
    const value = code!;
    try {
      origin(request);
      const jar = cookieValues(request);
      const key = jar.credential
        ? tokenDigest("rate", jar.credential)
        : clientAddress(request, d.trustedProxies);
      if (!rate(response, "scoring:" + key, jar.credential ? 35 : 150, 60_000)) return;
      const form = await readGuestForm(request, judgingFormLimits);
      const prior = service.guest(value, jar.credential);
      const keyToClear = draftKey(value, request, "scoring", prior);
      const input = revisionRequest(form);
      if (form.operation === "discussion") {
        if (!LIVE_JUDGING_DISCUSSION) missingJudging();
        service.discussionAction(
          { code: value, credential: jar.credential },
          requireUuid(form.round, "round"),
          { save: input, unchanged: form.confirmUnchanged === "1" },
        );
        leave(response, rootPath(value) + "?saved=1");
        return;
      }
      const result = service.submitSheet(
        { code: value },
        { ...jar, submissionId: input.submissionId },
        input,
      );
      saved(request, response, value, result, "scoring", keyToClear);
    } catch (error) {
      refused(request, response, value, error);
    }
  });

  if (LIVE_JUDGING_DISCUSSION)
    registerGuestForm(d, "/party/:code/consent", async (request, response, { code }) => {
      try {
        origin(request);
        const credential = cookieValues(request).credential;
        if (
          !credential ||
          !rate(response, "consent:" + tokenDigest("rate", credential), 35, 60_000)
        ) {
          if (!response.headersSent)
            refuse(
              response,
              403,
              "party.consent",
              "Return with your private recovery link to change consent.",
            );
          return;
        }
        const form = await readGuestForm(request, { maxBytes: 512, maxFields: 2 });
        if (form.share !== "1" && form.share !== "0")
          throw new ApplicationError({
            category: "validation",
            code: "party.consent",
            clientMessage: "Choose a comparison preference.",
          });
        service.discussionAction({ code: code!, credential }, requireUuid(form.round, "round"), {
          consent: form.share === "1",
        });
        leave(response, rootPath(code!));
      } catch (error) {
        refused(request, response, code!, error);
      }
    });

  d.router.get("/party/:code/print", (request, response, { code }) => {
    let print: ReturnType<typeof service.guestPrint>;
    try {
      print = service.guestPrint(code!, cookieValues(request).credential);
    } catch (error) {
      const { status } = report(error, "tasting_party.print");
      const message =
        error instanceof ApplicationError
          ? error.clientMessage
          : "The evaluation could not be read. Try again.";
      return view(response, status, { page: "judging", party: { error: message } });
    }
    printJudging(
      d,
      response,
      print.snapshot,
      [{ evaluation: print.evaluation, revision: print.revision }],
      requestUrl(request).searchParams,
      { mystery: print.mystery, hideIdentity: print.hideIdentity },
    );
  });

  if (LIVE_JUDGING_DISCUSSION)
    d.router.get("/party/:code/discussion", (request, response, { code }) => {
      try {
        const jar = cookieValues(request);
        if (
          !jar.credential ||
          !limits.consume("poll:" + tokenDigest("rate", jar.credential), 35, 60_000)
        )
          return sendJson(response, 403, { active: false });
        const guest = service.guest(code!, jar.credential);
        if (!guest.discussion)
          return sendJson(response, guest.participant ? 200 : 403, { active: false });
        sendJson(response, 200, { active: true, ...guest.discussion });
      } catch {
        sendJson(response, 404, { active: false });
      }
    });

  for (const action of ["switch", "recovery-link"] as const) {
    registerGuestForm(d, "/party/:code/" + action, async (request, response, { code }) => {
      const value = code!;
      try {
        origin(request);
        const jar = cookieValues(request);
        const form = await readGuestForm(request, { maxBytes: 1024, maxFields: 1 });
        if (form.confirm !== "1") {
          if (service.isTasting(value))
            return reply(response, 200, tastingPage(request, response, value));
          const guest = service.guest(value, jar.credential);
          return reply(response, 200, guestPage(request, response, value, guest));
        }
        if (action === "switch") {
          service.switch(value, jar.credential);
          cookies(response, value, [
            [sessionCookie, "", 0],
            [browserCookie, randomPartyToken(), 86_400],
          ]);
          leave(response, rootPath(value) + "?switched=1");
        } else {
          const issued = service.newRecovery(value, jar.credential);
          recoveryView(
            response,
            value,
            issued.recovery,
            service.isTasting(value) ? undefined : issued.receipt,
          );
        }
      } catch (error) {
        refused(request, response, value, error);
      }
    });
  }

  // Register the shared main party URL once, passing through v1 traffic in its existing handler.
  return handle;
}
