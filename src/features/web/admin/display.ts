import { redirect } from "../../../infrastructure/http/html.ts";
import { ApplicationError, isApplicationError } from "../../../shared/errors.ts";
import type {
  DefaultThemeView,
  DisplayStudioView,
  DisplaySummaryView,
} from "../../../shared/web/admin-display.ts";
import { displayStylesheetHref } from "../../display/palette.ts";
import type { WebRouteDependencies } from "../contracts.ts";
import {
  safeBottomLineResource,
  safeDisplayResource,
  safeTapCardResource,
} from "../presenters/display.ts";
import { createPublicShell } from "../shell.ts";
import { actor, type AdminContext } from "./context.ts";
import {
  displayAccentLabel,
  displayAccentOptions,
  displayFontLabel,
  displayFontOptions,
  displayThemeLabel,
  displayThemeOptions,
} from "./display-options.ts";
import { invalidForm } from "./forms.ts";
import {
  autosaveFieldStrings,
  registerAdminGet,
  requiredAutosaveField,
  validationFieldsFor,
} from "./http.ts";
import { sendAdminShell } from "./shell.ts";
import { previewSampleCard } from "./tap-presentation.ts";
import { registerFormAction, registerView, requireViewSession } from "./views.ts";

const DISPLAY = "/admin/display";
const SHARED = `${DISPLAY}/shared`;

export function registerDisplayPages(dependencies: WebRouteDependencies): void {
  const { dashboardService, displayService } = dependencies;
  const shell = dependencies.publicShell ?? createPublicShell(undefined, false, false);
  /** The choices, and the dashboard through the projection that guests get. */
  const studio = (): DisplayStudioView => {
    const { theme, accent } = displayService.getSettings();
    const dashboard = dashboardService.getDashboard();
    const isSample = dashboard.taps.length === 0;
    return {
      stylesheet: displayStylesheetHref(theme, accent, "all"),
      themes: displayThemeOptions(),
      fonts: displayFontOptions(),
      accents: displayAccentOptions(),
      dashboard: isSample
        ? { ...dashboard, taps: [previewSampleCard(displayService.getTapCardSettings())] }
        : dashboard,
      isSample,
    };
  };
  for (const page of [DISPLAY, SHARED, `${DISPLAY}/this-display`]) {
    registerAdminGet(dependencies, page, (_request, response) =>
      sendAdminShell(dependencies, response),
    );
  }
  // The page around this frame sends it what to draw. Drawing it is no use of the session.
  dependencies.router.get(`${DISPLAY}/preview`, (request, response) => {
    try {
      requireViewSession(dependencies, request);
    } catch (error) {
      if (!isApplicationError(error) || error.category !== "unauthorized") throw error;
      redirect(response, SHARED);
      return;
    }
    const { theme, accent, font } = displayService.getSettings();
    shell.sendPreview(response, displayStylesheetHref(theme, accent, font));
  });
  registerView(dependencies, "/api/admin/display/view", (): DisplaySummaryView => {
    const { tapboardName, theme, accent, font } = displayService.getSettings();
    return {
      tapboardName,
      theme: displayThemeLabel(theme),
      accent: displayAccentLabel(accent),
      font: displayFontLabel(font),
    };
  });
  registerView(dependencies, "/api/admin/display/shared/view", (): DefaultThemeView => {
    const look = displayService.getSettings();
    const tapCards = displayService.getTapCardSettings();
    const bottomLine = displayService.getBottomLineSettings();
    return {
      ...studio(),
      look: { revision: look.revision, ...safeDisplayResource(look) },
      tapCards: { revision: tapCards.revision, ...safeTapCardResource(tapCards) },
      bottomLine: { revision: bottomLine.revision, ...safeBottomLineResource(bottomLine) },
      tapOrder: tapOrder(dependencies),
    };
  });
  registerView(dependencies, "/api/admin/display/this-display/view", studio);
}

function tapOrder({ tapService }: WebRouteDependencies): DefaultThemeView["tapOrder"] {
  const { tapIds, isCustom } = tapService.getDisplayOrder();
  const taps = new Map(tapService.listTaps().map((tap) => [tap.id, tap]));
  return {
    revision: tapIds.join(),
    isCustom,
    taps: tapIds.map((id) => {
      const { tapNumber, name, enabled } = taps.get(id)!;
      return {
        id,
        label: `Tap ${tapNumber}${name === null ? "" : ` · ${name}`}`,
        isHidden: !enabled,
      };
    }),
  };
}

/**
 * The page's own saves name the revision `updatedAt`, as every form of the console does. Pages
 * from before it still send `expectedRevision`.
 */
const revisionOf = (form: Readonly<Record<string, string>>): number =>
  Number(form.updatedAt ?? form.expectedRevision);

export function registerDisplayMutations(dependencies: WebRouteDependencies): void {
  const sharedFields = [
    "updatedAt",
    "expectedRevision",
    "tapboardName",
    "theme",
    "font",
    "accent",
    "accentCustom",
    "layoutMode",
  ];
  /** The Default theme form's save, shared by the form post and the live save. */
  const saveShared = (form: Readonly<Record<string, string>>, context: AdminContext) => {
    if (!form.tapboardName?.trim()) invalidForm("Enter a Tapboard name.", "tapboardName");
    // The Custom choice posts accent=custom plus the colour picker's #rrggbb.
    const accent = form.accent === "custom" ? form.accentCustom?.toLowerCase() : form.accent;
    if (form.accent === "custom" && !/^#[0-9a-f]{6}$/u.test(accent ?? ""))
      invalidForm("Choose a custom color as #rrggbb.", "accentCustom");
    // Units and serving temperature live on the System page; keep their current values.
    // expectedRevision still rejects the save if either changed meanwhile.
    const current = dependencies.displayService.getSettings();
    return dependencies.displayService.updateSettings(
      {
        expectedRevision: revisionOf(form),
        tapboardName: form.tapboardName,
        theme: form.theme,
        font: form.font,
        accent,
        unitSystem: current.unitSystem,
        showServingTemperature: current.showServingTemperature,
        layoutMode: form.layoutMode,
        timeZone: current.timeZone,
      },
      actor(context),
    );
  };
  registerFormAction(
    dependencies,
    "/admin/display/shared",
    SHARED,
    (form, context) => {
      saveShared(form, context);
    },
    {
      notice: "Default theme saved.",
      autosave: {
        // The display service checks the revision, so a stale one (a Units save on System
        // counts) answers 409.
        handle: (body, context) => {
          const fields = autosaveFieldStrings(body, sharedFields);
          const updated = saveShared(fields, context);
          return { resource: safeDisplayResource(updated), revision: updated.revision };
        },
        current: () => {
          const current = dependencies.displayService.getSettings();
          return { current: safeDisplayResource(current), revision: current.revision };
        },
        validationFields: validationFieldsFor(sharedFields),
      },
    },
  );
  // Units, serving temperature and the time zone are edited on the System page but stored
  // with the display settings; every other field keeps its current value.
  const unitsFields = [
    "updatedAt",
    "expectedDisplayRevision",
    "unitSystem",
    "showServingTemperature",
    "timeZone",
  ];
  const saveUnits = (form: Readonly<Record<string, string>>, context: AdminContext) => {
    const current = dependencies.displayService.getSettings();
    return dependencies.displayService.updateSettings(
      {
        expectedRevision: Number(form.updatedAt ?? form.expectedDisplayRevision),
        tapboardName: current.tapboardName,
        theme: current.theme,
        font: current.font,
        accent: current.accent,
        unitSystem: form.unitSystem,
        showServingTemperature: form.showServingTemperature === "true",
        layoutMode: current.layoutMode,
        // A System page opened before this field existed posts none; keep the saved zone.
        timeZone: form.timeZone ?? current.timeZone,
      },
      actor(context),
    );
  };
  const unitsView = (settings: ReturnType<typeof dependencies.displayService.getSettings>) => ({
    unitSystem: settings.unitSystem,
    showServingTemperature: settings.showServingTemperature,
    timeZone: settings.timeZone,
  });
  registerFormAction(
    dependencies,
    "/admin/system/units",
    "/admin/system",
    (form, context) => {
      saveUnits(form, context);
    },
    {
      notice: "Units and time zone saved.",
      autosave: {
        // The display service checks the revision, so a stale one (a Default theme save counts)
        // answers 409.
        handle: (body, context) => {
          const fields = autosaveFieldStrings(body, unitsFields);
          if (fields.updatedAt === undefined)
            requiredAutosaveField(fields, "expectedDisplayRevision");
          const updated = saveUnits(fields, context);
          return { resource: unitsView(updated), revision: updated.revision };
        },
        current: () => {
          const current = dependencies.displayService.getSettings();
          return { current: unitsView(current), revision: current.revision };
        },
        validationFields: validationFieldsFor(unitsFields),
      },
    },
  );
  const tapCardFields = [
    "updatedAt",
    "expectedRevision",
    "showAbv",
    "showIbu",
    "showOg",
    "showFg",
    "showSrm",
    "remainingMode",
  ];
  /** The Tap-card metrics form's save; an unchecked switch posts nothing (or "false"). */
  const saveTapCard = (form: Readonly<Record<string, string>>, context: AdminContext) =>
    dependencies.displayService.updateTapCardSettings(
      {
        expectedRevision: revisionOf(form),
        showAbv: form.showAbv === "true",
        showIbu: form.showIbu === "true",
        showOg: form.showOg === "true",
        showFg: form.showFg === "true",
        showSrm: form.showSrm === "true",
        remainingMode: form.remainingMode,
      },
      actor(context),
    );
  registerFormAction(
    dependencies,
    "/admin/display/tap-card",
    SHARED,
    (form, context) => {
      saveTapCard(form, context);
    },
    {
      notice: "Tap cards saved.",
      autosave: {
        // The display service checks this form's own revision, so a stale one answers 409.
        handle: (body, context) => {
          const fields = autosaveFieldStrings(body, tapCardFields);
          const updated = saveTapCard(fields, context);
          return { resource: safeTapCardResource(updated), revision: updated.revision };
        },
        current: () => {
          const current = dependencies.displayService.getTapCardSettings();
          return { current: safeTapCardResource(current), revision: current.revision };
        },
        validationFields: validationFieldsFor(tapCardFields),
      },
    },
  );
  const bottomLineFields = [
    "updatedAt",
    "expectedRevision",
    "showOnDeck",
    "showConditioning",
    "showColdCrashing",
    "showFermenting",
  ];
  const saveBottomLine = (form: Readonly<Record<string, string>>, context: AdminContext) =>
    dependencies.displayService.updateBottomLineSettings(
      {
        expectedRevision: revisionOf(form),
        showOnDeck: form.showOnDeck === "true",
        showConditioning: form.showConditioning === "true",
        showColdCrashing: form.showColdCrashing === "true",
        showFermenting: form.showFermenting === "true",
      },
      actor(context),
    );
  registerFormAction(
    dependencies,
    "/admin/display/bottom-line",
    SHARED,
    (form, context) => {
      saveBottomLine(form, context);
    },
    {
      notice: "Bottom line saved.",
      autosave: {
        handle: (body, context) => {
          const fields = autosaveFieldStrings(body, bottomLineFields);
          const updated = saveBottomLine(fields, context);
          return { resource: safeBottomLineResource(updated), revision: updated.revision };
        },
        current: () => {
          const current = dependencies.displayService.getBottomLineSettings();
          return { current: safeBottomLineResource(current), revision: current.revision };
        },
        validationFields: validationFieldsFor(bottomLineFields),
      },
    },
  );
  registerFormAction(
    dependencies,
    `${DISPLAY}/tap-order`,
    SHARED,
    (form, context) => {
      if (form.updatedAt !== tapOrder(dependencies).revision)
        throw new ApplicationError({
          category: "conflict",
          code: "display.tap_order_stale",
          clientMessage:
            "The Taps or their order changed on another device. This is the order now, so try again.",
        });
      if (form.direction === "number") {
        dependencies.tapService.resetDisplayOrder(actor(context));
      } else {
        if (form.direction !== "up" && form.direction !== "down")
          invalidForm("Choose where to move the Tap.");
        dependencies.tapService.moveInDisplayOrder(
          form.tapId ?? "",
          form.direction === "up" ? -1 : 1,
          actor(context),
        );
      }
      return { notice: "Tap order saved.", revision: tapOrder(dependencies).revision };
    },
    {
      record: () => {
        const { revision, ...record } = tapOrder(dependencies);
        return { current: record, revision };
      },
    },
  );
}
