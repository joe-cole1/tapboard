import { vocabulary } from "../story/flavor/server-catalog.ts";
import { randomUUID } from "node:crypto";
import type { IncomingMessage, ServerResponse } from "node:http";
import { reportFailure } from "../../infrastructure/diagnostics.ts";
import { sendJson } from "../../infrastructure/http/error-mapper.ts";
import { parseCookieHeader } from "../../infrastructure/http/security/cookie.ts";
import { validateMutationOrigin } from "../../infrastructure/http/security/origin.ts";
import { isApplicationError } from "../../shared/errors.ts";
import { requireUuid } from "../../shared/validation.ts";
import { displayStylesheetHref } from "../display/palette.ts";
import { TASTING_AXES } from "../../shared/story/flavor/recipe-flavor.ts";
import { readAnswer, type PartyAnswer } from "../../shared/tasting-parties/answers.ts";
import {
  randomPartyToken,
  RECEIPT_MAX_AGE_SECONDS,
  validPartyToken,
  type TastingPartyService,
} from "../tasting-parties/service.ts";
import { common } from "../../shared/tasting/answers.ts";
import type { CasualPage, GuestRefusal, GuestReply } from "../../shared/web/party.ts";
import { readGuestForm, registerGuestForm } from "./guest-forms.ts";
import { createPublicShell } from "./shell.ts";
import type { WebRouteDependencies } from "./contracts.ts";
import { requestUrl } from "./admin/context.ts";
import { comparisonBars, partyStyle, partyStyleRange } from "./tasting-party-view.ts";

type Dependencies = Pick<
  WebRouteDependencies,
  | "router"
  | "dashboardService"
  | "liveUpdates"
  | "publicShell"
  | "canonicalOrigin"
  | "logger"
  | "displayService"
  | "storyService"
  | "tastingPartyService"
  | "partyJudgingService"
>;
type OpenView = Extract<ReturnType<TastingPartyService["guest"]>, { state: "open" }>;
const cookieName = "tapboard_party";
const receiptCookieName = "tapboard_party_receipt";
const feedback = {
  invalid: "Check your answers and try again.",
  words: "Choose up to three flavor words or choose None of these.",
  empty: "Answer at least one bar or choose a flavor word.",
  full: "This tasting party has reached its answer limit.",
  origin: "Open the original party link and try again.",
  unavailable: "Your answer could not be saved. Try again.",
  answer_id: "Open the party link again to start an answer in this browser.",
};

function partyCookies(request: IncomingMessage) {
  try {
    const cookies = parseCookieHeader(request.headers.cookie);
    const token = cookies.get(cookieName);
    return {
      token: validPartyToken(token) ? token : undefined,
      receipt: cookies.get(receiptCookieName),
    };
  } catch {
    return { token: undefined, receipt: undefined };
  }
}

function setPartyHeaders(response: ServerResponse) {
  response.setHeader("x-robots-tag", "noindex, nofollow");
  response.setHeader("referrer-policy", "same-origin");
}

export function showPartyPage(
  d: Pick<Dependencies, "displayService" | "publicShell" | "liveUpdates">,
  response: ServerResponse,
  status: number,
  title: string,
  data: Omit<CasualPage, "title"> = {},
  livePosition = d.liveUpdates.position(),
) {
  const { theme, accent, font } = d.displayService.getSettings();
  const shell = d.publicShell ?? createPublicShell(undefined, false, false);
  shell.send(response, status, {
    title: title + " · Tapboard",
    stylesheet: displayStylesheetHref(theme, accent, font),
    data: { page: "party", party: { title, ...data } },
    livePosition,
  });
}

export function registerPartyRoutes(
  d: Dependencies,
  unified: ReturnType<typeof import("./judging-party-routes.ts").registerUnifiedParties>,
) {
  const secure = d.canonicalOrigin?.startsWith("https://") ? "; Secure" : "";

  function setCookie(
    response: ServerResponse,
    path: string,
    name: string,
    value: string,
    maxAge: number,
  ) {
    response.setHeader(
      "set-cookie",
      `${name}=${value}; Path=${path}; HttpOnly; SameSite=Lax${secure}; Max-Age=${maxAge}`,
    );
  }

  function offerCookie(response: ServerResponse, path: string) {
    setCookie(response, path, cookieName, randomPartyToken(), 34560000);
  }

  function showForm(response: ServerResponse, path: string, view: OpenView, livePosition: string) {
    const identity = view.identity && d.storyService.getPartyDrink(view.identity);
    if (view.identity && !identity)
      return showPartyPage(d, response, 200, "This tasting party has ended");
    const facts =
      identity && view.predictions
        ? [
            identity.style,
            identity.abv === null ? null : `${identity.abv}% ABV`,
            identity.ibu === null ? null : `${identity.ibu} IBU`,
          ].filter(Boolean)
        : [];
    const style = partyStyle(d.storyService, view.identity, view.styleCode);
    const tinted = view.predictions?.words ?? [];
    const suggestions = [...new Set([...tinted, ...common])];
    const shown = view.answer;
    showPartyPage(
      d,
      response,
      200,
      identity?.beverageName || "Tasting party",
      {
        predictions: view.predictions !== null,
        style: style && { name: style.name, source: style.source },
        form: {
          path,
          facts,
          answered: !!view.answer,
          answerId: shown?.id ?? randomUUID(),
          bars: view.axes.map((key) => ({
            key,
            ...TASTING_AXES[key],
            selected: shown?.choices.stops[key],
            shown: view.predictions?.stops[key],
            style: partyStyleRange(style, key),
          })),
          suggestions,
          picks: shown?.choices.words ?? [],
          tinted,
          extra: vocabulary.filter((word) => !suggestions.includes(word)),
          none: shown?.choices.words?.length === 0,
        },
      },
      livePosition,
    );
  }

  /** What a guest sees who isn't filling in the form. */
  function results(
    response: ServerResponse,
    code: string,
    token: string | undefined,
    receipt: string | undefined,
  ): CasualPage {
    const path = "/party/" + code;
    const result = d.tastingPartyService.comparison(code, token, receipt);
    if (!result) return { title: "This tasting party has ended" };
    if (result.receipt !== receipt)
      setCookie(response, path, receiptCookieName, result.receipt, RECEIPT_MAX_AGE_SECONDS);
    const style = partyStyle(d.storyService, result.identity, result.styleCode);
    return {
      title: "Answer saved",
      editHref: result.phase === "voting" ? path + "?edit=1" : null,
      refreshHref: path,
      phase: result.phase,
      immediate: result.immediate,
      style: style && { name: style.name, source: style.source },
      comparison: {
        bars: comparisonBars(result.axes, result.answer, result.group, style),
        words: result.answer.words,
        group: result.group,
        approved: result.phase === "approved",
      },
    };
  }

  function reply(response: ServerResponse, status: number, body: GuestReply | GuestRefusal) {
    sendJson(response, status, { ...body });
  }

  d.router.get("/party", (_request, response) =>
    showPartyPage(d, response, 404, "Party link not found"),
  );
  d.router.get("/party/:code", (request, response, { code }) => {
    setPartyHeaders(response);
    const livePosition = d.liveUpdates.position();
    const wantsJson =
      requestUrl(request).searchParams.get("view") === "results" &&
      request.headers.accept === "application/json";
    const present = (status: number, title: string, data: Omit<CasualPage, "title"> = {}) => {
      if (wantsJson) sendJson(response, status, { title, ...data });
      else showPartyPage(d, response, status, title, data, livePosition);
    };
    try {
      if (d.partyJudgingService.isUnified(code!)) return unified(request, response, code!);
      const { token, receipt } = partyCookies(request);
      const view = d.tastingPartyService.guest(code!, token);
      if (view.state === "unknown") return present(404, "Party link not found");
      const path = "/party/" + code;
      const editing = requestUrl(request).searchParams.get("edit") === "1";
      if (view.state !== "open" || (view.answer && !editing)) {
        const { title, ...page } = results(response, code!, token, receipt);
        return present(200, title, page);
      }
      if (wantsJson) return present(200, "Tasting party");
      if (!token) offerCookie(response, path);
      showForm(response, path, view, livePosition);
    } catch {
      if (response.headersSent) response.destroy();
      else present(500, "Tasting party unavailable");
    }
  });
  registerGuestForm(d, "/party/:code", async (request, response, { code }) => {
    setPartyHeaders(response);
    const refuse = (status: number, reason: string, message: string, party?: CasualPage) =>
      reply(response, status, {
        error: {
          code: "party." + reason,
          message,
          ...(party ? { current: { page: "party", party } } : {}),
        },
      });
    if (!validPartyToken(code)) return refuse(404, "not_found", "Party link not found");
    const path = "/party/" + code;
    if (!validateMutationOrigin(request.headers.origin, d.canonicalOrigin))
      return refuse(403, "origin", feedback.origin);
    try {
      const form = await readGuestForm(request, { maxBytes: 2048, maxFields: 20 });
      const { token, receipt } = partyCookies(request);
      const view = d.tastingPartyService.guest(code, token);
      const ended = () =>
        refuse(
          409,
          "ended",
          "The host has closed voting. Your answer was not saved.",
          results(response, code, token, receipt),
        );
      if (view.state !== "open") return ended();
      const { id: postedId, ...choices } = form;
      const id = requireUuid(postedId, "answer");
      if (!token) {
        offerCookie(response, path);
        return refuse(
          409,
          "cookies",
          "Cookies are blocked. Allow them for this site, then submit again. Your choices are still here.",
        );
      }
      let answer: PartyAnswer;
      try {
        answer = readAnswer(vocabulary, choices, view.axes);
      } catch (error) {
        const field = isApplicationError(error) ? error.details?.field : undefined;
        if (field === "answers") return refuse(400, field, feedback.empty);
        if (field !== "words") throw error;
        const isBoth = choices.none && Object.keys(choices).some((key) => key.startsWith("word_"));
        return refuse(
          400,
          field,
          isBoth ? "Choose flavor words or None of these, not both." : feedback.words,
        );
      }
      const result = d.tastingPartyService.submit(code, token, id, answer);
      if (result.state === "saved")
        setCookie(response, path, receiptCookieName, result.receipt, RECEIPT_MAX_AGE_SECONDS);
      if (result.state === "unavailable") return ended();
      if (result.state !== "saved") return refuse(409, result.state, feedback[result.state]);
      reply(response, 200, {
        page: "party",
        party: results(response, code, token, result.receipt),
      });
    } catch (error) {
      if (response.headersSent) {
        response.destroy();
        return;
      }
      const { status } = reportFailure(error, {
        operation: "tasting_party.guest",
        ...(d.logger ? { logger: d.logger } : {}),
      });
      if (isApplicationError(error)) refuse(status, "invalid", feedback.invalid);
      else refuse(status, "unavailable", feedback.unavailable);
    }
  });
}
