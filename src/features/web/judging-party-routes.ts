import { vocabulary } from "../story/flavor/server-catalog.ts";
import { missingJudging } from "../judging/service.ts";
import { LIVE_JUDGING_DISCUSSION } from "../judging/lifecycle.ts";
import { randomUUID } from "node:crypto";
import type { IncomingMessage, ServerResponse } from "node:http";
import { reportFailure } from "../../infrastructure/diagnostics.ts";
import { ApplicationError } from "../../shared/errors.ts";
import { requireUuid } from "../../shared/validation.ts";
import { fieldErrors, sendJson } from "../../infrastructure/http/error-mapper.ts";
import { redirect } from "../../infrastructure/http/html.ts";
import { clientAddress } from "../../infrastructure/http/security/client-address.ts";
import { parseCookieHeader } from "../../infrastructure/http/security/cookie.ts";
import { validateMutationOrigin } from "../../infrastructure/http/security/origin.ts";
import { displayStylesheetHref } from "../display/palette.ts";
import { entryView } from "../../shared/judging/entry.ts";
import type { PartyJudgingService } from "../judging/party-service.ts";
import { tokenDigest } from "../judging/participants.ts";
import { readAnswer } from "../../shared/tasting-parties/answers.ts";
import { randomPartyToken, validPartyToken } from "../tasting-parties/service.ts";
import { TASTING_AXES } from "../../shared/story/flavor/recipe-flavor.ts";
import { common } from "../../shared/tasting/answers.ts";
import { judgingFormLimits, revisionRequest } from "./admin/judging.ts";
import { requestUrl } from "./admin/context.ts";
import type { GuestPage, GuestRefusal, GuestReply, JudgingPage } from "../../shared/web/party.ts";
import { readGuestForm, sendsJson } from "./guest-forms.ts";
import { createPublicShell } from "./shell.ts";
import type { WebRouteDependencies } from "./contracts.ts";
import { printJudging } from "./judging-print.ts";
import { guestResult, judgeEditor } from "./judging-view.ts";
import { comparisonBars, partyStyle, partyStyleRange } from "./tasting-party-view.ts";

type Dependencies = Pick<
  WebRouteDependencies,
  | "publicShell"
  | "liveUpdates"
  | "canonicalOrigin"
  | "trustedProxies"
  | "logger"
  | "router"
  | "displayService"
  | "storyService"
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
          ? (data.party.title ?? "Tasting party") + " · Tapboard"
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

  /** Answers a form with the page to go on with. */
  function answer(
    request: IncomingMessage,
    response: ServerResponse,
    data: Exclude<GuestPage, { page: "party" }>,
  ) {
    if (sendsJson(request)) reply(response, 200, data);
    else view(response, 200, data);
  }

  function leave(request: IncomingMessage, response: ServerResponse, address: string) {
    if (sendsJson(request)) reply(response, 200, { redirect: address });
    else redirect(response, address);
  }

  function errorPage(
    request: IncomingMessage,
    response: ServerResponse,
    status: number,
    code: string,
    message: string,
    retryAfterSeconds?: number,
  ) {
    if (retryAfterSeconds !== undefined)
      response.setHeader("retry-after", String(retryAfterSeconds));
    if (sendsJson(request))
      reply(response, status, {
        error: { code, message, ...(retryAfterSeconds === undefined ? {} : { retryAfterSeconds }) },
      });
    else view(response, status, { page: "judging", party: { error: message } });
  }

  function rate(
    request: IncomingMessage,
    response: ServerResponse,
    key: string,
    maximum: number,
    period: number,
  ) {
    if (limits.consume(key, maximum, period)) return true;
    errorPage(
      request,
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
    request: IncomingMessage,
    response: ServerResponse,
    code: string,
    recovery: string,
    receipt: number,
    clearDraft?: string,
    moveDrafts?: { from: string; to: string },
  ) {
    answer(request, response, {
      page: "recovery",
      party: {
        path: rootPath(code),
        receipt: String(receipt).padStart(3, "0"),
        recoveryLink: d.canonicalOrigin + "/party/recover#" + recovery,
        clearDraft,
        moveDrafts,
      },
    });
  }

  function guestPage(
    request: IncomingMessage,
    response: ServerResponse,
    code: string,
    guest: Guest,
    options: {
      error?: string | undefined;
      draft?: Readonly<Record<string, string>>;
      clearDraft?: string;
      /** The section whose form was just saved. */
      saved?: "casual" | "scoring";
    } = {},
  ): { readonly page: "judging"; readonly party: JudgingPage } {
    // Return before preparing any personal page data for a revoked credential.
    if (guest.blocked) return { page: "judging", party: { blocked: true, error: options.error } };
    const discussion = LIVE_JUDGING_DISCUSSION ? guest.discussion : null;
    const q = requestUrl(request).searchParams;
    const draft = options.draft ?? {};
    const browser = cookieValues(request).browser;
    const jar = browser ?? randomPartyToken();
    if (!browser && !guest.participant && !guest.blocked)
      cookies(response, code, [[browserCookie, jar, 86_400]]);
    const path = rootPath(code);
    const section =
      !guest.entry ||
      (guest.hasCasual &&
        (draft.operation === "casual" ||
          (options.saved ?? q.get("section")) === "casual" ||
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
    const editingCasual =
      guest.casualOpen && (!guest.answer || q.get("edit") === "1" || draft.operation === "casual");
    const showScoreForm =
      (guest.canScore &&
        (!guest.evaluation || q.get("edit") === "1" || draft.operation === "structured")) ||
      discussion?.status === "pending";
    const identity = guest.legacyIdentity
      ? { tapId: guest.legacyIdentity.tapId, assignmentId: guest.legacyIdentity.assignmentId }
      : guest.beverageId
        ? { beverageId: guest.beverageId }
        : null;
    const style = partyStyle(d.storyService, identity, guest.styleCode);
    const drink = guest.predictions && identity ? d.storyService.getPartyDrink(identity) : null;
    const facts = drink
      ? [
          drink.style,
          drink.abv === null ? null : drink.abv + "% ABV",
          drink.ibu === null ? null : drink.ibu + " IBU",
        ].filter(Boolean)
      : [];

    const picks =
      draft.operation === "casual"
        ? readAnswer(
            vocabulary,
            Object.fromEntries(
              Object.entries(draft).filter(([key]) => key !== "operation" && key !== "id"),
            ),
            [...guest.axes],
            true,
          )
        : guest.answer?.choices;
    const tinted = guest.predictions?.words ?? [];
    const suggestions = [...new Set([...tinted, ...common])];
    const editor =
      guest.entry &&
      judgeEditor(
        guest.entry,
        guest.evaluation,
        guest.revision,
        Object.fromEntries(
          Object.entries(draft).filter(([key]) =>
            /^(?:displayName|realName|email|bjcpId|judgeStatus|otherCredentials|remember|submissionId|inspection|styleGuess|(?:score|observation|descriptor|fault|scale|qualification)\.[A-Za-z -]+)$/u.test(
              key,
            ),
          ),
        ),
        guest.mystery,
      );
    const result = guest.result;
    return {
      page: "judging",
      party: {
        path,
        section,
        error: options.error,
        clearDraft:
          options.clearDraft ??
          (options.saved === "casual" || q.get("saved") === "1"
            ? section === "casual"
              ? casualDraftKey
              : discussion?.status !== "pending"
                ? scoreDraftKey
                : null
            : null),
        title: guest.identity ?? (guest.hasCasual ? "Tasting party" : "BJCP judging"),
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
        casual: guest.hasCasual
          ? {
              facts,
              path: path + "/casual",
              draftKey: casualDraftKey,
              answerId: draft.id ?? randomUUID(),
              answered: !!guest.answer,
              bars: guest.axes.map((key) => ({
                key,
                ...TASTING_AXES[key],
                selected: picks?.stops[key],
                shown: guest.predictions?.stops[key],
                style: partyStyleRange(style, key),
              })),
              suggestions,
              picks: picks?.words ?? [],
              tinted,
              extra: vocabulary.filter((word) => !suggestions.includes(word)),
              none: picks?.words?.length === 0,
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
  d.router.post("/party/recover", async (request, response) => {
    try {
      origin(request);
      const key = "recovery:" + clientAddress(request, d.trustedProxies);
      if (!rate(request, response, key, 40, 60_000)) return;
      const form = await readGuestForm(request, { maxBytes: 512, maxFields: 1 });
      const redeemed = service.redeem(form.recovery ?? "");
      cookies(response, redeemed.code, [[sessionCookie, redeemed.token, year]]);
      leave(request, response, rootPath(redeemed.code));
    } catch {
      const message = "This recovery link is unavailable. It may have expired or been revoked.";
      if (sendsJson(request))
        reply(response, 404, { error: { code: "party.recovery_unavailable", message } });
      else view(response, 404, { page: "recovery", party: { error: message } });
    }
  });

  // The legacy routes remain responsible for v1 parties. Specific paths above must win over :code.
  function handle(request: IncomingMessage, response: ServerResponse, code: string) {
    const livePosition = d.liveUpdates.position();
    const guest = service.guest(code, cookieValues(request).credential);
    view(response, 200, guestPage(request, response, code, guest), livePosition);
  }

  d.router.post("/party/:code/casual", async (request, response, { code }) => {
    const value = code!;
    let form: Readonly<Record<string, string>> = {};
    try {
      origin(request);
      const jar = cookieValues(request);
      const key = jar.credential
        ? tokenDigest("rate", jar.credential)
        : clientAddress(request, d.trustedProxies);
      if (!rate(request, response, "casual:" + key, jar.credential ? 35 : 150, 60_000)) return;
      form = await readGuestForm(request, { maxBytes: 2048, maxFields: 20 });
      const { id, ...answer } = form;
      const result = service.submitCasual(
        value,
        { ...jar, submissionId: requireUuid(id, "submission") },
        answer,
      );
      saved(request, response, value, result, "casual");
    } catch (error) {
      refused(request, response, value, error, { ...form, operation: "casual" });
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
        request,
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
    if (clearDraft || sendsJson(request)) {
      const guest = service.guest(code, cookieValues(request).credential);
      const options = { saved: section, ...(clearDraft ? { clearDraft } : {}) };
      return answer(request, response, guestPage(request, response, code, guest, options));
    }
    redirect(response, rootPath(code) + "?section=" + section + "&saved=1");
  }

  function refused(
    request: IncomingMessage,
    response: ServerResponse,
    code: string,
    error: unknown,
    draft: Readonly<Record<string, string>>,
  ) {
    if (response.headersSent) return response.destroy();
    if (
      error instanceof Error &&
      "code" in error &&
      typeof error.code === "string" &&
      error.code.startsWith("SQLITE_BUSY")
    ) {
      response.setHeader("retry-after", "2");
      return errorPage(
        request,
        response,
        503,
        "sqlite.busy",
        "The database is busy. Your local draft was kept. Go back and try again.",
      );
    }
    const failure = report(error, "tasting_party.guest");
    let guest: Guest | undefined;
    try {
      guest = service.guest(code, cookieValues(request).credential);
    } catch {
      /* Use a generic response. */
    }
    const message = failure.code.startsWith("sqlite.")
      ? "The database is busy. Retry your submission."
      : error instanceof ApplicationError
        ? error.clientMessage
        : "The evaluation could not be saved. Try again.";
    if (!guest) return errorPage(request, response, failure.status, failure.code, message);
    // The page that sent the form still has what was typed, so only its new state goes back.
    if (sendsJson(request)) {
      const current = guestPage(request, response, code, guest);
      const fields = fieldErrors(error, { code: failure.code, message });
      return reply(response, failure.status, {
        error: { code: failure.code, message, ...(fields ? { fields } : {}), current },
      });
    }
    let safe = draft;
    if (draft.operation === "casual") {
      try {
        readAnswer(
          vocabulary,
          Object.fromEntries(
            Object.entries(draft).filter(([key]) => key !== "operation" && key !== "id"),
          ),
          [...guest.axes],
          true,
        );
      } catch {
        safe = { operation: "casual" };
      }
    }
    const page = guestPage(request, response, code, guest, { error: message, draft: safe });
    return view(response, failure.status, page);
  }

  d.router.post("/party/:code/scoring", async (request, response, { code }) => {
    const value = code!;
    let form: Readonly<Record<string, string>> = {};
    try {
      origin(request);
      const jar = cookieValues(request);
      const key = jar.credential
        ? tokenDigest("rate", jar.credential)
        : clientAddress(request, d.trustedProxies);
      if (!rate(request, response, "scoring:" + key, jar.credential ? 35 : 150, 60_000)) return;
      form = await readGuestForm(request, judgingFormLimits);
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
        leave(request, response, rootPath(value) + "?saved=1");
        return;
      }
      const result = service.submitSheet(
        { code: value },
        { ...jar, submissionId: input.submissionId },
        input,
      );
      saved(request, response, value, result, "scoring", keyToClear);
    } catch (error) {
      refused(request, response, value, error, form);
    }
  });

  if (LIVE_JUDGING_DISCUSSION)
    d.router.post("/party/:code/consent", async (request, response, { code }) => {
      try {
        origin(request);
        const credential = cookieValues(request).credential;
        if (
          !credential ||
          !rate(request, response, "consent:" + tokenDigest("rate", credential), 35, 60_000)
        ) {
          if (!response.headersSent)
            errorPage(
              request,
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
        leave(request, response, rootPath(code!));
      } catch (error) {
        refused(request, response, code!, error, {});
      }
    });

  d.router.get("/party/:code/print", (request, response, { code }) => {
    let print: ReturnType<typeof service.guestPrint>;
    try {
      print = service.guestPrint(code!, cookieValues(request).credential);
    } catch (error) {
      const { status, code } = report(error, "tasting_party.print");
      const message =
        error instanceof ApplicationError
          ? error.clientMessage
          : "The evaluation could not be read. Try again.";
      return errorPage(request, response, status, code, message);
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
    d.router.post("/party/:code/" + action, async (request, response, { code }) => {
      const value = code!;
      try {
        origin(request);
        const jar = cookieValues(request);
        const form = await readGuestForm(request, { maxBytes: 1024, maxFields: 1 });
        if (form.confirm !== "1") {
          const guest = service.guest(value, jar.credential);
          return answer(request, response, guestPage(request, response, value, guest));
        }
        if (action === "switch") {
          service.switch(value, jar.credential);
          cookies(response, value, [
            [sessionCookie, "", 0],
            [browserCookie, randomPartyToken(), 86_400],
          ]);
          leave(request, response, rootPath(value) + "?switched=1");
        } else {
          const issued = service.newRecovery(value, jar.credential);
          recoveryView(request, response, value, issued.recovery, issued.receipt);
        }
      } catch (error) {
        refused(request, response, value, error, {});
      }
    });
  }

  // Register the shared main party URL once, passing through v1 traffic in its existing handler.
  return handle;
}
