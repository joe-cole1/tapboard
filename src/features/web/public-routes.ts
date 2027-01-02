import type { ServerResponse } from "node:http";
import { sendJson } from "../../infrastructure/http/error-mapper.ts";
import { readFormBody } from "../../infrastructure/http/form.ts";
import { redirect } from "../../infrastructure/http/html.ts";
import { requireMutationOrigin } from "../../infrastructure/http/security/origin.ts";
import { ApplicationError, isApplicationError } from "../../shared/errors.ts";
import { errorStatus, reportFailure } from "../../infrastructure/diagnostics.ts";
import { displayStylesheetHref, displayThemeColors } from "../display/palette.ts";
import { messageLocation, requestUrl } from "./admin/context.ts";
import { dateLabel, timestampLabel } from "./admin/presentation.ts";
import { beverageTypeLabel } from "./admin/beverage-presentation.ts";
import type { PublicStoryView } from "../../shared/story/types.ts";
import type { StoryResponse } from "../../shared/web/bootstrap.ts";
import { likesLabel } from "./rating-presentation.ts";
import { createPublicShell } from "./shell.ts";
import { acceptsJson, oneRequestHeader } from "./admin/http.ts";
import type {
  RegisterPublicRoutesDependencies,
  SendTapWarsVoteErrorDependencies,
} from "./contracts.ts";

/**
 * Readable forms of the story values the page shows as text. The dates appear only in the
 * Admin sections, so only an Admin request passes the display time zone.
 */
export function storyLabels(story: PublicStoryView, timeZone: string) {
  const { beverageType } = story.presentation;
  const { assignedAt, estimate, fillDate, servingsRemaining, statusMessage } = story.currentFill;
  return {
    // An old or missing reading cannot support a forecast, as on the Tap's card.
    servings:
      statusMessage === null && servingsRemaining !== null
        ? String(Math.max(0, Math.floor(servingsRemaining)))
        : null,
    estimate: statusMessage === null ? estimate : null,
    fillDate: fillDate === null ? null : dateLabel(fillDate),
    beverageType: beverageType === null ? null : beverageTypeLabel(beverageType),
    assigned:
      assignedAt === null
        ? null
        : { datetime: assignedAt, label: timestampLabel(assignedAt, timeZone) },
  };
}

export function registerPublicRoutes(dependencies: RegisterPublicRoutesDependencies): void {
  const shell = dependencies.publicShell ?? createPublicShell(undefined, false, false);
  function storyResponse(tapId: string): StoryResponse | undefined {
    const story = dependencies.storyService.getStory(tapId);
    if (story === undefined) return undefined;
    const { history: _history, ...projection } = story;
    return { ...projection, likes: dependencies.ratingsService.publicLikes(tapId) };
  }
  dependencies.router.get("/", (_request, response) => {
    const livePosition = dependencies.liveUpdates.position();
    const dashboard = dependencies.dashboardService.getDashboard();
    const { theme, accent, font } = dashboard.sharedDisplay;
    shell.send(response, 200, {
      title: dashboard.header.tapboardName,
      themeColors: displayThemeColors(theme),
      stylesheet: displayStylesheetHref(theme, accent, font),
      data: { page: "dashboard", dashboard },
      livePosition,
    });
  });
  dependencies.router.get("/taps/:tapId/story", (_request, response, params) => {
    const livePosition = dependencies.liveUpdates.position();
    const tapId = params.tapId!;
    const story = storyResponse(tapId) ?? null;
    const sharedDisplay = dependencies.dashboardService.getDisplayDefaults();
    const header = dependencies.dashboardService.getHeader();
    shell.send(response, story ? 200 : 404, {
      title: `${story?.title ?? "Story unavailable"} · ${header.tapboardName}`,
      themeColors: displayThemeColors(sharedDisplay.theme),
      stylesheet: displayStylesheetHref(
        sharedDisplay.theme,
        sharedDisplay.accent,
        sharedDisplay.font,
      ),
      data: { page: "story", tapId, story, sharedDisplay, header },
      livePosition,
    });
  });
  dependencies.router.get("/api/public/dashboard", (_request, response) => {
    sendJson(response, 200, { ...dependencies.dashboardService.getDashboard() });
  });
  dependencies.router.get("/api/public/dashboard/header", (_request, response) => {
    sendJson(response, 200, { ...dependencies.dashboardService.getHeader() });
  });
  dependencies.router.get("/api/public/dashboard/display", (_request, response) => {
    sendJson(response, 200, { ...dependencies.dashboardService.getDisplayDefaults() });
  });
  dependencies.router.get("/api/public/dashboard/on-deck", (_request, response) => {
    sendJson(response, 200, { ...dependencies.dashboardService.getOnDeck() });
  });
  dependencies.router.get("/api/public/tap-wars", (_request, response) => {
    sendJson(response, 200, { tapWars: dependencies.publicTapWarsService.getVisible() });
  });
  dependencies.router.post(
    "/api/public/tap-wars/:warId/votes",
    async (request, response, params) => {
      const wantsJson = acceptsJson(oneRequestHeader(request.headers.accept));
      try {
        requireMutationOrigin(request.headers.origin, dependencies.canonicalOrigin);
        const form = await readFormBody(request, { maxBytes: 256, maxFields: 1 });
        if (
          Object.keys(form).length !== 1 ||
          !Object.hasOwn(form, "side") ||
          (form.side !== "1" && form.side !== "2")
        ) {
          throw new ApplicationError({
            category: "validation",
            code: "tap_war.invalid_vote",
            clientMessage: "Choose one valid Tap War side.",
          });
        }
        dependencies.tapWarsService.vote(params.warId!, form.side === "1" ? 1 : 2);
        if (wantsJson) {
          sendJson(response, 200, { tapWars: dependencies.publicTapWarsService.getVisible() });
          return;
        }
        redirect(response, "/#tap-wars");
      } catch (error) {
        if (response.headersSent) throw error;
        reportFailure(error, {
          operation: "public.tap_war.vote",
          ...(dependencies.logger ? { logger: dependencies.logger } : {}),
        });
        if (isApplicationError(error) && error.code === "tap_war.ineligible") {
          // vote() commits the pause before reporting this conflict, so it is a
          // real state change rather than a rejected attempt.
          dependencies.liveUpdates.publish({ name: "tap_wars.updated", target: "tap-wars" });
        }
        if (wantsJson) {
          sendTapWarsVoteError(dependencies, response, error);
          return;
        }
        const message = isApplicationError(error)
          ? error.clientMessage
          : "The vote could not be recorded.";
        redirect(response, `${messageLocation("/", "error", message)}#tap-wars`);
      }
    },
  );
  dependencies.router.get("/api/public/dashboard/taps/:tapId", (_request, response, params) => {
    const tap = dependencies.dashboardService.getTap(params.tapId!);
    if (tap === undefined) {
      sendJson(response, 404, { error: { code: "tap.not_public", message: "Tap not found." } });
      return;
    }
    sendJson(response, 200, { ...tap });
  });
  dependencies.router.get("/api/public/taps/:tapId/story", (_request, response, params) => {
    const story = storyResponse(params.tapId!);
    if (story === undefined) {
      sendJson(response, 404, {
        error: { code: "tap.story_not_public", message: "Story not found." },
      });
      return;
    }
    sendJson(response, 200, { ...story });
  });
  dependencies.router.post("/api/public/taps/:tapId/ratings", async (request, response, params) => {
    const wantsJson = acceptsJson(oneRequestHeader(request.headers.accept));
    const tapId = params.tapId!;
    const back = `/taps/${encodeURIComponent(tapId)}/story`;
    try {
      requireMutationOrigin(request.headers.origin, dependencies.canonicalOrigin);
      const form = await readFormBody(request, { maxBytes: 256, maxFields: 1 });
      dependencies.ratingsService.rate(tapId, form.rating);
      // What guests didn't like is for the operator, so the answer has only the likes.
      if (wantsJson)
        sendJson(response, 200, {
          rated: true,
          likes: likesLabel(dependencies.ratingsService.publicLikes(tapId)),
        });
      else redirect(response, `${back}?rated=yes#story-rating`);
    } catch (error) {
      if (response.headersSent) throw error;
      reportFailure(error, {
        operation: "public.tap.rate",
        ...(dependencies.logger ? { logger: dependencies.logger } : {}),
      });
      if (!wantsJson) {
        redirect(response, `${back}?rated=no#story-rating`);
        return;
      }
      const known = isApplicationError(error);
      sendJson(response, known ? errorStatus(error.category) : 500, {
        error: {
          code: known ? error.code : "internal.unexpected",
          message: known ? error.clientMessage : "The rating could not be counted.",
        },
      });
    }
  });
  dependencies.router.get("/api/public/events", (request, response) => {
    dependencies.liveUpdates.connectPublic(
      response,
      oneRequestHeader(request.headers["last-event-id"]) ??
        requestUrl(request).searchParams.get("since"),
      { buildId: shell.buildId, workspace: shell.workspace },
    );
  });
}

export function sendTapWarsVoteError(
  dependencies: SendTapWarsVoteErrorDependencies,
  response: ServerResponse,
  error: unknown,
): void {
  if (isApplicationError(error)) {
    sendJson(response, errorStatus(error.category), {
      error: { code: error.code, message: error.clientMessage },
      tapWars: dependencies.publicTapWarsService.getVisible(),
    });
    return;
  }
  sendJson(response, 500, {
    error: { code: "internal.unexpected", message: "The vote could not be recorded." },
    tapWars: dependencies.publicTapWarsService.getVisible(),
  });
}
