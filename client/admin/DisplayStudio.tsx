import { useEffect, useLayoutEffect, useRef, useState } from "preact/hooks";
import type { PublicDisplayDefaultsView } from "../../src/shared/web/dashboard.ts";
import type {
  DefaultThemeView,
  DisplayStudioView,
  DisplaySummaryView,
} from "../../src/shared/web/admin-display.ts";
import { Choice } from "../shared/components/Choice.tsx";
import {
  preferencesKey,
  readPreferences,
  type DisplayPreferences,
} from "../shared/display-preferences.ts";
import { AccentPicker, chosenAccent, FontCards, ThemeCards } from "./DisplayChoices.tsx";
import { DisplayPreview } from "./DisplayPreview.tsx";
import {
  ActionForm,
  AdminLink,
  Breadcrumb,
  Field,
  secondary,
  Toggle,
  useAction,
  type FormBindings,
} from "./forms.tsx";
import { Section, Tabs } from "./parts.tsx";
import { AdminView, type PageProps } from "./view.tsx";

const DISPLAY = "/admin/display";
const SHARED = `${DISPLAY}/shared`;
const THIS_DISPLAY = `${DISPLAY}/this-display`;
const ACTIONS = "/api/admin/display/actions";
const STUDIO = "Display Studio";

export function DisplayStudio(page: PageProps) {
  if (page.path === SHARED)
    return (
      <AdminView<DefaultThemeView>
        {...page}
        resource="/api/admin/display/shared/view"
        heading="Default theme"
        title={`Default theme · ${STUDIO}`}
      >
        {(view, bindings) => <DefaultTheme view={view} {...bindings} />}
      </AdminView>
    );
  if (page.path === THIS_DISPLAY)
    return (
      <AdminView<DisplayStudioView>
        {...page}
        resource="/api/admin/display/this-display/view"
        heading="This display"
        title={`This display · ${STUDIO}`}
      >
        {(view, { api }) => (
          <ThisDisplay
            view={view}
            storageKey={preferencesKey(api.workspace.value === "simulation")}
          />
        )}
      </AdminView>
    );
  return (
    <AdminView<DisplaySummaryView> {...page} resource="/api/admin/display/view" heading={STUDIO}>
      {(view) => <Summary view={view} />}
    </AdminView>
  );
}

function StudioTabs({ current }: { current: string }) {
  return (
    <Tabs
      tabs={{
        label: STUDIO,
        items: [
          { label: "Overview", href: DISPLAY },
          { label: "Default theme", href: SHARED },
          { label: "This display", href: THIS_DISPLAY },
        ].map((item) => ({ ...item, current: item.href === current })),
      }}
    />
  );
}

function Summary({ view }: { view: DisplaySummaryView }) {
  return (
    <>
      <Breadcrumb title={STUDIO} />
      <header class="page-header">
        <h1>{STUDIO}</h1>
        <p>How Tapboard looks on every screen, or on just this one.</p>
      </header>
      <StudioTabs current={DISPLAY} />
      <div class="auto-grid auto-grid--lg">
        <Section id="default-theme-card" title="Default theme">
          <p>Every display uses this unless a browser chooses its own.</p>
          <dl class="key-value-list">
            {[
              ["Tapboard name", view.tapboardName],
              ["Theme", view.theme],
              ["Accent color", view.accent],
              ["Font", view.font],
            ].map(([label, value]) => (
              <div key={label}>
                <dt>{label}</dt>
                <dd>{value}</dd>
              </div>
            ))}
          </dl>
          <AdminLink class={secondary} href={SHARED}>
            Edit default theme
          </AdminLink>
        </Section>
        <Section id="local-display-card" title="This display">
          <p>Give this browser its own look and units.</p>
          <p class="muted">Other displays stay as they are.</p>
          <AdminLink class={secondary} href={THIS_DISPLAY}>
            Edit this display
          </AdminLink>
        </Section>
      </div>
      <Section id="display-advanced" title="Tap cards">
        <p>Choose which numbers each card shows, and how it shows the beer that is left.</p>
        <AdminLink class={secondary} href={`${SHARED}#tap-card-settings`}>
          Edit Tap cards
        </AdminLink>
      </Section>
    </>
  );
}

const showStylesheet = (href: string) => {
  const link = document.querySelector<HTMLLinkElement>("[data-display-stylesheet]");
  if (link && link.getAttribute("href") !== href) link.href = href;
};

/**
 * Loads every font for the font cards, and follows an accent that was saved. The document stays
 * open for other pages, and some of them show the public look, so they get the chosen font back.
 */
function useStylesheet({ stylesheet, dashboard }: DisplayStudioView) {
  const chosen = useRef("");
  chosen.current = stylesheet.replace(
    "font=all",
    `font=${encodeURIComponent(dashboard.sharedDisplay.font)}`,
  );
  useLayoutEffect(() => showStylesheet(stylesheet), [stylesheet]);
  useLayoutEffect(() => () => showStylesheet(chosen.current), []);
}

function LayoutOptions({ selected }: { selected: string }) {
  return (
    <>
      <Choice value="scroll" selected={selected === "scroll"}>
        Scroll
      </Choice>
      <Choice value="rotation" selected={selected === "rotation"}>
        Rotate automatically
      </Choice>
    </>
  );
}

const NUMBERS = [
  ["showAbv", "ABV"],
  ["showIbu", "IBU"],
  ["showOg", "OG"],
  ["showFg", "FG"],
  ["showSrm", "SRM"],
] as const;

const REMAINING = [
  ["percent", "% remaining"],
  ["pints", "Pints remaining"],
  ["pours", "Pours remaining"],
  ["volume", "Volume"],
] as const;

const GROUPS = [
  ["showOnDeck", "On Deck"],
  ["showConditioning", "Conditioning"],
  ["showColdCrashing", "Cold crashing"],
  ["showFermenting", "Fermenting"],
] as const;

function DefaultTheme({ view, ...bindings }: FormBindings & { view: DefaultThemeView }) {
  const { look, tapCards, bottomLine } = view;
  // Each form is a record of its own, with its own chain of saved revisions.
  const tapCardRevision = useRef<FormBindings["revision"]["current"]>(undefined);
  const bottomLineRevision = useRef<FormBindings["revision"]["current"]>(undefined);
  /** What the form shows and the server doesn't know yet. The next view takes its place. */
  const [draft, setDraft] = useState<{
    revision: number;
    display: Partial<PublicDisplayDefaultsView>;
  }>();
  // Another accent keeps the custom color, so Undo has it back.
  const customColor = useRef(look.accentCustom);
  customColor.current = look.accentCustom ?? customColor.current;
  useStylesheet(view);

  return (
    <>
      <Breadcrumb parents={[{ label: STUDIO, href: DISPLAY }]} title="Default theme" />
      <header class="page-header">
        <h1>Default theme</h1>
        <p>
          Every display uses these settings unless a browser chooses its own on{" "}
          <AdminLink href={THIS_DISPLAY}>This display</AdminLink>.
        </p>
      </header>
      <StudioTabs current={SHARED} />
      <div class="display-editor">
        <DisplayPreview
          view={view}
          display={{
            ...view.dashboard.sharedDisplay,
            ...(draft?.revision === look.revision ? draft.display : {}),
          }}
        />
        <div class="display-editor__settings">
          <Section id="default-theme-heading" title="Look and feel">
            <div
              onInput={(event) => {
                const form = new FormData(event.currentTarget.querySelector("form")!);
                setDraft({
                  revision: look.revision,
                  display: {
                    ...Object.fromEntries(form),
                    accent: chosenAccent(form),
                  } as Partial<PublicDisplayDefaultsView>,
                });
              }}
            >
              <ActionForm
                {...bindings}
                action={`${ACTIONS}/shared`}
                label="Save default theme"
                fields={{ updatedAt: String(look.revision) }}
                submitClass={secondary}
                autosave
              >
                <Field label="Tapboard name">
                  <input
                    name="tapboardName"
                    defaultValue={look.tapboardName}
                    maxLength={80}
                    required
                  />
                </Field>
                <ThemeCards options={view.themes} selected={look.theme} />
                <FontCards options={view.fonts} selected={look.font} />
                <AccentPicker
                  options={view.accents}
                  selected={look.accent}
                  customColor={customColor.current}
                />
                <Field label="More than six Taps">
                  <select name="layoutMode">
                    <LayoutOptions selected={look.layoutMode} />
                  </select>
                </Field>
                <p class="muted">
                  Units and serving temperature are on the{" "}
                  <AdminLink href="/admin/system#units-heading">System</AdminLink> page.
                </p>
              </ActionForm>
            </div>
          </Section>
          <Section
            id="tap-card-settings"
            title="Tap cards"
            intro="What each card shows. A Tap can choose its own on its page."
          >
            <ActionForm
              {...bindings}
              revision={tapCardRevision}
              action={`${ACTIONS}/tap-card`}
              label="Save Tap cards"
              fields={{ updatedAt: String(tapCards.revision) }}
              submitClass={secondary}
              autosave
            >
              <fieldset class="fieldset">
                <legend>Numbers shown</legend>
                <div class="auto-grid auto-grid--xs">
                  {NUMBERS.map(([name, label]) => (
                    <Toggle key={name} name={name} checked={tapCards[name]}>
                      {label}
                    </Toggle>
                  ))}
                </div>
              </fieldset>
              <Field label="Beer left">
                <select name="remainingMode">
                  {REMAINING.map(([value, label]) => (
                    <Choice key={value} value={value} selected={tapCards.remainingMode === value}>
                      {label}
                    </Choice>
                  ))}
                </select>
              </Field>
            </ActionForm>
          </Section>
          <TapOrder order={view.tapOrder} {...bindings} />
          <Section
            id="bottom-line-heading"
            title="Bottom line"
            intro="What's next, in one line under the Tap cards. The line disappears when it has nothing to show."
          >
            <ActionForm
              {...bindings}
              revision={bottomLineRevision}
              action={`${ACTIONS}/bottom-line`}
              label="Save bottom line"
              fields={{ updatedAt: String(bottomLine.revision) }}
              submitClass={secondary}
              autosave
            >
              <fieldset class="fieldset">
                <legend>Groups shown</legend>
                <div class="auto-grid auto-grid--xs">
                  {GROUPS.map(([name, label]) => (
                    <Toggle key={name} name={name} checked={bottomLine[name]}>
                      {label}
                    </Toggle>
                  ))}
                </div>
              </fieldset>
              <p class="muted">
                Batches come from Brewfather, or from the stage you set on a{" "}
                <AdminLink href="/admin/beverages">beverage</AdminLink>.
              </p>
            </ActionForm>
          </Section>
        </div>
      </div>
    </>
  );
}

function TapOrder({ order, ...bindings }: FormBindings & { order: DefaultThemeView["tapOrder"] }) {
  const revision = useRef<FormBindings["revision"]["current"]>(undefined);
  const status = useAction({
    ...bindings,
    revision,
    stale: () => {
      revision.current = undefined;
    },
  });
  // A quick second move builds on the first one's answer. An order can come back later, so what
  // was acknowledged counts only until the page shows it.
  useLayoutEffect(() => {
    if (revision.current?.acknowledged === order.revision) revision.current = undefined;
  }, [order]);
  const pressed = useRef<HTMLButtonElement | null>(null);
  // Moving a row takes the focus from the button that was pressed.
  useLayoutEffect(() => {
    pressed.current?.focus();
    pressed.current = null;
  }, [order.revision]);
  const send = (fields: Record<string, string>) =>
    void status.submit(`${ACTIONS}/tap-order`, { updatedAt: order.revision, ...fields });
  const steps = [
    ["up", 0],
    ["down", order.taps.length - 1],
  ] as const;

  return (
    <Section
      id="tap-order-heading"
      title="Tap order"
      intro="The order on the display. Admin, phone tags and your devices keep going by number."
    >
      {order.taps.length === 0 ? (
        <p class="muted">There are no Taps yet.</p>
      ) : (
        <ol class="display-order">
          {order.taps.map((tap, index) => (
            <li key={tap.id}>
              <span>
                {tap.label}
                {tap.isHidden && <small class="muted"> Hidden</small>}
              </span>
              <div class="cluster">
                {steps.map(([direction, end]) => (
                  <button
                    key={direction}
                    type="button"
                    class={secondary}
                    aria-disabled={status.pending || index === end}
                    onClick={(event) => {
                      if (index === end) return;
                      pressed.current = event.currentTarget;
                      send({ tapId: tap.id, direction });
                    }}
                  >
                    Move {direction}
                    <span class="sr-only"> {tap.label}</span>
                  </button>
                ))}
              </div>
            </li>
          ))}
        </ol>
      )}
      {order.isCustom && (
        <button
          type="button"
          class={secondary}
          aria-disabled={status.pending}
          onClick={() => send({ direction: "number" })}
        >
          Use number order
        </button>
      )}
      <output class="autosave-status" aria-live="polite">
        {status.notice}
      </output>
      {status.error && (
        <p class="error" role="alert">
          {status.error}
        </p>
      )}
    </Section>
  );
}

/** What the form chooses differently from the default theme. */
function readChoices(element: HTMLFormElement): DisplayPreferences {
  const form = new FormData(element);
  const { accentCustom: _color, ...choices } = Object.fromEntries(form);
  return Object.fromEntries(
    Object.entries({ ...choices, accent: chosenAccent(form) })
      .filter(([, value]) => value !== "")
      .map(([name, value]) => [name, name === "showServingTemperature" ? value === "true" : value]),
  );
}

const PREFERENCES_KEPT = "This display saved locally.";
const PREFERENCES_RESET = "This display now uses the default theme.";
const STORAGE_REFUSED =
  "This browser doesn't let Tapboard keep choices, so this display still uses the default theme.";

/** Choices of this browser alone, which stay in its own storage. */
function ThisDisplay({ view, storageKey }: { view: DisplayStudioView; storageKey: string }) {
  const [choices, setChoices] = useState(() => readPreferences(storageKey));
  const [message, setMessage] = useState("");
  /** Counts the times the form starts over with other choices than those picked in it. */
  const [round, setRound] = useState(0);
  useStylesheet(view);

  function startOver() {
    setChoices(readPreferences(storageKey));
    setRound((count) => count + 1);
  }
  useEffect(() => {
    const follow = (event: StorageEvent) => {
      if (event.key === storageKey || event.key === null) startOver();
    };
    window.addEventListener("storage", follow);
    return () => window.removeEventListener("storage", follow);
  }, [storageKey]);

  function choose(form: HTMLFormElement) {
    const next = readChoices(form);
    setChoices(next);
    try {
      localStorage.setItem(storageKey, JSON.stringify({ version: 1, overrides: next }));
      setMessage(PREFERENCES_KEPT);
    } catch {
      setMessage(STORAGE_REFUSED);
    }
  }
  function reset() {
    try {
      localStorage.removeItem(storageKey);
    } catch {
      // Nothing was kept, so this display already uses the default theme.
    }
    startOver();
    setMessage(PREFERENCES_RESET);
  }

  const isCustom = choices.accent?.startsWith("#");
  const temperature = choices.showServingTemperature;
  return (
    <>
      <Breadcrumb parents={[{ label: STUDIO, href: DISPLAY }]} title="This display" />
      <header class="page-header">
        <h1>This display</h1>
        <p>
          These choices are stored only in this browser. “Use default” follows future changes to the{" "}
          <AdminLink href={SHARED}>default theme</AdminLink>.
        </p>
      </header>
      <StudioTabs current={THIS_DISPLAY} />
      <div class="display-editor">
        <DisplayPreview view={view} display={{ ...view.dashboard.sharedDisplay, ...choices }} />
        <div class="display-editor__settings">
          <Section id="local-settings-heading" title="Look and units">
            <form
              key={round}
              class="form"
              data-display-preferences
              onSubmit={(event) => event.preventDefault()}
              onInput={(event) => choose(event.currentTarget)}
            >
              <ThemeCards options={view.themes} selected={choices.theme ?? ""} canInherit />
              <FontCards options={view.fonts} selected={choices.font ?? ""} canInherit />
              <AccentPicker
                options={view.accents}
                selected={isCustom ? "custom" : (choices.accent ?? "")}
                customColor={isCustom ? choices.accent : undefined}
                canInherit
              />
              <Field label="Units">
                <select name="unitSystem">
                  <Choice value="" selected={choices.unitSystem === undefined}>
                    Use default
                  </Choice>
                  <Choice value="us" selected={choices.unitSystem === "us"}>
                    US customary
                  </Choice>
                  <Choice value="metric" selected={choices.unitSystem === "metric"}>
                    Metric
                  </Choice>
                </select>
              </Field>
              <Field label="Serving temperature">
                <select name="showServingTemperature">
                  <Choice value="" selected={temperature === undefined}>
                    Use default
                  </Choice>
                  <Choice value="true" selected={temperature === true}>
                    Shown
                  </Choice>
                  <Choice value="false" selected={temperature === false}>
                    Hidden
                  </Choice>
                </select>
              </Field>
              <Field label="More than six Taps">
                <select name="layoutMode">
                  <Choice value="" selected={choices.layoutMode === undefined}>
                    Use default
                  </Choice>
                  <LayoutOptions selected={choices.layoutMode ?? ""} />
                </select>
              </Field>
            </form>
            <button class={secondary} type="button" data-reset-preferences onClick={reset}>
              Reset to default theme
            </button>
            <p data-display-preference-status role="status" aria-live="polite">
              {message}
            </p>
          </Section>
        </div>
      </div>
    </>
  );
}
