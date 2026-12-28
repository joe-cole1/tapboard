import { randomUUID } from "node:crypto";
import type { IncomingMessage, ServerResponse } from "node:http";
import { readFormBody } from "../../infrastructure/http/form.ts";
import { redirect, sendHtml } from "../../infrastructure/http/html.ts";
import { parseCookieHeader } from "../../infrastructure/http/security/cookie.ts";
import { validateMutationOrigin } from "../../infrastructure/http/security/origin.ts";
import { isApplicationError } from "../../shared/errors.ts";
import { requireUuid } from "../../shared/validation.ts";
import { displayStylesheetHref } from "../display/palette.ts";
import { TASTING_AXES } from "../story/flavor/recipe-flavor.ts";
import { readAnswer, type PartyAnswer } from "../tasting-parties/answers.ts";
import {
  randomPartyToken,
  validPartyToken,
  type TastingPartyService,
} from "../tasting-parties/service.ts";
import { common, vocabulary } from "../tasting/answers.ts";
import type { WebRouteDependencies } from "./contracts.ts";
import { requestUrl } from "./admin/context.ts";

type Dependencies = Pick<
  WebRouteDependencies,
  | "router"
  | "renderer"
  | "canonicalOrigin"
  | "displayService"
  | "storyService"
  | "tastingPartyService"
>;
type OpenView = Extract<ReturnType<TastingPartyService["guest"]>, { state: "open" }>;
const cookieName = "tapboard_party";
const feedback = {
  invalid: "Check your answers and try again.",
  words: "Choose up to three flavor words or choose None of these.",
  empty: "Answer at least one bar or choose a flavor word.",
  full: "This tasting party has reached its answer limit.",
  origin: "Open the original party link and try again.",
  unavailable: "Your answer could not be saved. Try again.",
  answer_id: "Open the party link again to start an answer in this browser.",
};

function browserToken(request: IncomingMessage) {
  try {
    const token = parseCookieHeader(request.headers.cookie).get(cookieName);
    return validPartyToken(token) ? token : undefined;
  } catch {
    return undefined;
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

export function registerPartyRoutes(d: Dependencies) {
  function offerCookie(response: ServerResponse, path: string) {
    const secure = d.canonicalOrigin?.startsWith("https://") ? "; Secure" : "";
    response.setHeader(
      "set-cookie",
      `${cookieName}=${randomPartyToken()}; Path=${path}; HttpOnly; SameSite=Lax${secure}; Max-Age=34560000`,
    );
  }

  function showForm(
    response: ServerResponse,
    path: string,
    view: OpenView,
    error: string | null,
    draft?: { id: string; choices: PartyAnswer; none: boolean },
    draftStatus = 409,
  ) {
    const identity =
      view.identity &&
      d.storyService.getPartyDrink(view.identity.tapId, view.identity.assignmentId);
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
        bars: view.axes.map((key) => ({
          key,
          ...TASTING_AXES[key],
          selected: shown?.choices.stops[key],
          shown: view.predictions?.stops[key],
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
      const token = browserToken(request);
      const view = d.tastingPartyService.guest(code!, token);
      if (view.state === "unknown") return showPartyPage(d, response, 404, "Party link not found");
      if (view.state !== "open")
        return showPartyPage(d, response, 200, "This tasting party has ended");
      const path = "/party/" + code;
      const query = requestUrl(request).searchParams;
      const notice = query.get("feedback") ?? "";
      const error = Object.hasOwn(feedback, notice)
        ? feedback[notice as keyof typeof feedback]
        : null;
      const editing = query.get("edit") === "1" || error !== null;
      if (!token) offerCookie(response, path);
      if (view.answer && !editing)
        return showPartyPage(d, response, 200, "Answer saved", { editHref: path + "?edit=1" });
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
      const token = browserToken(request);
      const view = d.tastingPartyService.guest(code, token);
      if (view.state !== "open") return redirect(response, path);
      const { id: postedId, ...choices } = form;
      const id = requireUuid(postedId, "answer");
      const draft = {
        id,
        choices: readAnswer(choices, view.axes, true),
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
        answer = readAnswer(choices, view.axes);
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
      redirect(
        response,
        result === "saved" || result === "unavailable" ? path : path + "?feedback=" + result,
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
