import { vocabulary } from "../story/flavor/server-catalog.ts";
import { randomUUID } from "node:crypto";
import type { IncomingMessage, ServerResponse } from "node:http";
import { readFormBody } from "../../infrastructure/http/form.ts";
import { redirect, sendHtml } from "../../infrastructure/http/html.ts";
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
import type { WebRouteDependencies } from "./contracts.ts";
import { requestUrl } from "./admin/context.ts";
import { comparisonBars, partyStyle, partyStyleRange } from "./tasting-party-view.ts";

type Dependencies = Pick<
  WebRouteDependencies,
  | "router"
  | "renderer"
  | "canonicalOrigin"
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
  d: Pick<Dependencies, "displayService" | "renderer">,
  response: ServerResponse,
  status: number,
  title: string,
  data: Readonly<Record<string, unknown>> = {},
) {
  const { theme, accent, font } = d.displayService.getSettings();
  sendHtml(
    response,
    status,
    d.renderer.render("/public/party", {
      title,
      stylesheet: displayStylesheetHref(theme, accent, font),
      ...data,
    }),
    { "x-robots-tag": "noindex, nofollow" },
  );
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

  function showForm(
    response: ServerResponse,
    path: string,
    view: OpenView,
    error: string | null,
    draft?: { id: string; choices: PartyAnswer; none: boolean },
    draftStatus = 409,
  ) {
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
    const shown = draft ?? view.answer;
    showPartyPage(
      d,
      response,
      draft ? draftStatus : 200,
      identity?.beverageName || "Tasting party",
      {
        path,
        facts,
        error,
        answered: !!view.answer,
        answerId: shown?.id ?? randomUUID(),
        predictions: view.predictions !== null,
        style,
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
        none: draft?.none ?? shown?.choices.words?.length === 0,
      },
    );
  }

  d.router.get("/party", (_request, response) =>
    showPartyPage(d, response, 404, "Party link not found"),
  );
  d.router.post("/party", (_request, response) => {
    setPartyHeaders(response);
    redirect(response, "/party");
  });
  d.router.get("/party/:code", (request, response, { code }) => {
    setPartyHeaders(response);
    try {
      if (d.partyJudgingService.isUnified(code!)) return unified(request, response, code!);
      const { token, receipt } = partyCookies(request);
      const view = d.tastingPartyService.guest(code!, token);
      if (view.state === "unknown") return showPartyPage(d, response, 404, "Party link not found");
      const path = "/party/" + code;
      const query = requestUrl(request).searchParams;
      const notice = query.get("feedback") ?? "";
      const error = Object.hasOwn(feedback, notice)
        ? feedback[notice as keyof typeof feedback]
        : null;
      const editing = query.get("edit") === "1" || error !== null;
      if (view.state !== "open" || (view.answer && !editing)) {
        const result = d.tastingPartyService.comparison(code!, token, receipt);
        if (!result) {
          return showPartyPage(d, response, 200, "This tasting party has ended");
        }
        if (result.receipt !== receipt)
          setCookie(response, path, receiptCookieName, result.receipt, RECEIPT_MAX_AGE_SECONDS);
        const style = partyStyle(d.storyService, result.identity, result.styleCode);
        return showPartyPage(d, response, 200, "Answer saved", {
          editHref: result.phase === "voting" ? path + "?edit=1" : null,
          refreshHref: path,
          phase: result.phase,
          immediate: result.immediate,
          style,
          comparison: {
            bars: comparisonBars(result.axes, result.answer, result.group, style),
            words: result.answer.words,
            group: result.group,
            approved: result.phase === "approved",
            personal: true,
          },
        });
      }
      if (!token) offerCookie(response, path);
      showForm(response, path, view, error);
    } catch {
      if (response.headersSent) response.destroy();
      else showPartyPage(d, response, 500, "Tasting party unavailable");
    }
  });
  d.router.post("/party/:code", async (request, response, { code }) => {
    setPartyHeaders(response);
    if (!validPartyToken(code)) return redirect(response, "/party");
    const path = "/party/" + code;
    if (!validateMutationOrigin(request.headers.origin, d.canonicalOrigin))
      return redirect(response, path + "?feedback=origin");
    try {
      const form = await readFormBody(request, { maxBytes: 2048, maxFields: 20 });
      const { token } = partyCookies(request);
      const view = d.tastingPartyService.guest(code, token);
      if (view.state !== "open") return redirect(response, path);
      const { id: postedId, ...choices } = form;
      const id = requireUuid(postedId, "answer");
      const draft = {
        id,
        choices: readAnswer(vocabulary, choices, view.axes, true),
        none: choices.none === "1",
      };
      if (!token) {
        offerCookie(response, path);
        return showForm(
          response,
          path,
          view,
          "Cookies are blocked. Allow them for this site, then submit again. Your choices are still here.",
          draft,
        );
      }
      let answer: PartyAnswer;
      try {
        answer = readAnswer(vocabulary, choices, view.axes);
      } catch (validationError) {
        if (
          isApplicationError(validationError) &&
          (validationError.details?.field === "words" ||
            validationError.details?.field === "answers")
        ) {
          return showForm(
            response,
            path,
            view,
            validationError.details.field === "words"
              ? draft.none && draft.choices.words?.length
                ? "Choose flavor words or None of these, not both."
                : feedback.words
              : feedback.empty,
            draft,
            400,
          );
        }
        throw validationError;
      }
      const result = d.tastingPartyService.submit(code, token, id, answer);
      if (result.state === "saved")
        setCookie(response, path, receiptCookieName, result.receipt, RECEIPT_MAX_AGE_SECONDS);
      redirect(
        response,
        result.state === "saved" || result.state === "unavailable"
          ? path
          : path + "?feedback=" + result.state,
      );
    } catch (error) {
      if (response.headersSent) {
        response.destroy();
        return;
      }
      let message = "unavailable";
      if (isApplicationError(error)) {
        switch (error.details?.field) {
          case "words":
            message = "words";
            break;
          case "answers":
            message = "empty";
            break;
          default:
            message = "invalid";
        }
      }
      redirect(response, path + "?feedback=" + message);
    }
  });
}
