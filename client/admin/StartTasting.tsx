import type { ComponentChildren } from "preact";
import { useEffect, useRef, useState } from "preact/hooks";
import type { TastingChoice, TastingStartView } from "../../src/shared/web/admin-parties.ts";
import { actionKey } from "../shared/action-key.ts";
import { Glass } from "../shared/TasteBars.tsx";
import { AdminLink, Breadcrumb, Field, primary, secondary, useAction } from "./forms.tsx";
import type { FormBindings } from "./forms.tsx";
import { api, OptionCards, PARTIES, Setting, TASTINGS } from "./party-parts.tsx";
import { useOpen } from "./view.tsx";

const STEPS = [
  { name: "Who", title: "Who is tasting?" },
  { name: "Beverages", title: "What are you tasting?" },
  { name: "Set up", title: "Set up the tasting" },
  { name: "What guests see", title: "What do guests see?" },
] as const;
const MAX_BEERS = 12;

/** What the address says: each choice that differs from how a tasting starts. */
function readChoices(url: string, view: TastingStartView) {
  const query = new URLSearchParams(url.split("?")[1]);
  const asked = query.get("beverage");
  const isSolo = query.get("who") === "solo";
  // Guests can taste a beverage in one tasting at a time. Somebody alone can always taste it.
  const free = view.choices.filter(({ openHref }) => isSolo || openHref === null);
  const named = new Set((query.get("beers") ?? "").split(","));
  const beers = query.has("beers")
    ? free.filter(({ key }) => named.has(key))
    : free.filter(({ beverageId }) => beverageId === asked);
  const isBlind = query.get("blind") === "1";
  const days = query.get("days") ?? String(view.retentionDays ?? 90);
  return {
    query,
    step: Math.min(Math.max(Number(query.get("step")) || 1, 1), STEPS.length),
    isSolo,
    beers,
    isLive: query.get("live") !== "0",
    isTimed: query.has("keep") ? query.get("keep") === "days" : view.retentionDays !== null,
    days,
    isBlind,
    // In a blind tasting, the range would give the style away.
    hasRange: query.has("range") ? query.get("range") === "1" : !isBlind,
    hasHints: query.get("hints") === "1",
    isPublic: query.get("public") !== "0",
  };
}

export function StartTasting({
  view,
  url,
  choose,
  ...bindings
}: FormBindings & {
  view: TastingStartView;
  url: string;
  choose: (url: string, isStep?: boolean) => void;
}) {
  const open = useOpen();
  const choices = readChoices(url, view);
  const { step, beers } = choices;
  // A retry names the same tasting, so an answer that got lost never starts a second one.
  const [id] = useState(actionKey);
  const status = useAction(bindings);
  const heading = useRef<HTMLHeadingElement>(null);
  const shown = useRef(step);
  useEffect(() => {
    if (shown.current === step) return;
    shown.current = step;
    window.scrollTo(0, 0);
    heading.current?.focus({ preventScroll: true });
  }, [step]);

  const address = (changes: Readonly<Record<string, string>>) => {
    const query = new URLSearchParams(choices.query);
    for (const [name, value] of Object.entries(changes)) query.set(name, value);
    return `${PARTIES}?${query.toString()}`;
  };
  const set = (name: string, value: string | boolean) =>
    choose(address({ [name]: typeof value === "string" ? value : value ? "1" : "0" }));
  const go = (next: number) => choose(address({ step: String(next) }), true);
  const back = (
    <button class={secondary} type="button" onClick={() => go(step - 1)}>
      Back
    </button>
  );
  const cancel = (
    <AdminLink class={secondary} href="/admin/tastings">
      Cancel
    </AdminLink>
  );
  const common = { choices, set };
  const isRefused = step > 1 && beers.length === 0 && step !== 2;
  const pages: Record<number, () => ComponentChildren> = {
    1: () => <Who {...common} back={cancel} next={() => go(2)} />,
    2: () => (
      <Beverages
        {...common}
        view={view}
        back={back}
        next={() => go(3)}
        solo={(beverage) => open(`/admin/beverages/${beverage}/taste`)}
      />
    ),
    3: () => <SetUp {...common} back={back} next={() => go(4)} />,
    4: () => (
      <WhatGuestsSee
        {...common}
        back={back}
        isPending={status.pending}
        next={() =>
          void status.submit(`${api(PARTIES)}/actions/start`, {
            id,
            beers: beers.map(({ key }) => key).join(","),
            identity: choices.isBlind ? "0" : "1",
            group: choices.isLive ? "1" : "0",
            bjcp: choices.hasRange ? "1" : "0",
            predictions: choices.hasHints ? "1" : "0",
            public: choices.isPublic ? "1" : "0",
            ...(choices.isTimed
              ? { retention: "timed", retentionDays: choices.days }
              : { retention: "forever" }),
          })
        }
      />
    ),
  };
  const shownStep = isRefused ? 2 : step;
  const count = choices.isSolo ? 2 : STEPS.length;
  const { name, title } = STEPS[shownStep - 1]!;
  return (
    <>
      <Breadcrumb parents={TASTINGS} title="Start tasting" />
      <header class="page-header">
        <h1 ref={heading} tabIndex={-1}>
          {title}
        </h1>
        {shownStep === 2 && (
          <p>{choices.isSolo ? "Pick one." : "Tick everything you want to taste."}</p>
        )}
      </header>
      <div class="wizard-steps">
        <p class="muted">
          Step {shownStep} of {count} · {name}
        </p>
        <progress max={count} value={shownStep} aria-hidden="true" />
      </div>
      {!view.hasAddress && !choices.isSolo && (
        <p class="warning">Configure Tapboard’s external origin before guests can join.</p>
      )}
      {pages[shownStep]!()}
      {status.error && (
        <p class="error" role="alert">
          {status.error}
        </p>
      )}
    </>
  );
}

interface StepProps {
  choices: ReturnType<typeof readChoices>;
  set: (name: string, value: string | boolean) => void;
  back: ComponentChildren;
  next: () => void;
}

function Bar({
  left,
  label,
  next,
  disabled = false,
  isWide = false,
  children,
}: {
  left: ComponentChildren;
  label: string;
  next: () => void;
  disabled?: boolean;
  isWide?: boolean;
  /** Beside the button. */
  children?: ComponentChildren;
}) {
  const button = (
    <button class={primary} type="button" disabled={disabled} onClick={next}>
      {label}
    </button>
  );
  return (
    <div class={isWide ? "action-bar action-bar--wide" : "action-bar"}>
      {left}
      {children ? (
        <span class="cluster">
          {children}
          {button}
        </span>
      ) : (
        button
      )}
    </div>
  );
}

function Who({ choices, set, back, next }: StepProps) {
  return (
    <>
      <OptionCards
        label="Who is tasting?"
        name="who"
        value={choices.isSolo ? "solo" : "group"}
        options={[
          {
            value: "group",
            title: "Group",
            help: "Guests scan one QR code and answer on their phones. You see the results on a big screen.",
          },
          {
            value: "solo",
            title: "Solo",
            help: "Only you. Pick one beverage and go straight to the bars.",
          },
        ]}
        onChange={(who) => set("who", who)}
      />
      <Bar left={back} label="Next: beverages" next={next} />
    </>
  );
}

function Beverages({
  view,
  choices: { beers, isSolo },
  set,
  back,
  next,
  solo,
}: StepProps & { view: TastingStartView; solo: (beverage: string) => void }) {
  const [filter, setFilter] = useState("");
  const wanted = filter.trim().toLowerCase();
  // A beverage on two Taps is one choice for somebody who tastes alone.
  const all = isSolo
    ? view.choices.filter(
        ({ beverageId }, index, list) =>
          list.findIndex((other) => other.beverageId === beverageId) === index,
      )
    : view.choices;
  const found = all.filter(({ name, style }) =>
    `${name} ${style ?? ""}`.toLowerCase().includes(wanted),
  );
  const groups = [
    { title: "On tap", items: found.filter(({ tap }) => tap !== null) },
    { title: "Not on tap", items: found.filter(({ tap }) => tap === null) },
  ].filter(({ items }) => items.length > 0);
  const chosen = isSolo ? beers.slice(0, 1) : beers;
  const isFull = !isSolo && chosen.length >= MAX_BEERS;
  const pick = (choice: TastingChoice) => {
    const others = chosen.filter(({ key }) => key !== choice.key);
    const keys = others.length < chosen.length ? others : isSolo ? [choice] : [...chosen, choice];
    set("beers", keys.map(({ key }) => key).join(","));
  };
  if (view.choices.length === 0)
    return (
      <section class="empty-state">
        <p>Add a beverage first.</p>
        <AdminLink class={primary} href="/admin/beverages">
          Open Beverages
        </AdminLink>
      </section>
    );
  return (
    <>
      <div class="form">
        <Field label="Search">
          <input
            type="search"
            placeholder="Name or style"
            value={filter}
            onInput={(event) => setFilter(event.currentTarget.value)}
          />
        </Field>
      </div>
      {groups.length === 0 && <p class="muted">No beverage matches.</p>}
      {groups.map(({ title, items }) => (
        <section key={title} aria-label={title}>
          <h2 class="list-title">{title}</h2>
          <ul class="beer-picks">
            {items.map((choice) => {
              const isChosen = chosen.some(({ key }) => key === choice.key);
              const isOpenElsewhere = !isSolo && choice.openHref !== null;
              return (
                <li key={choice.key}>
                  <label class="beer-pick">
                    <input
                      type={isSolo ? "radio" : "checkbox"}
                      name="beers"
                      value={choice.key}
                      checked={isChosen}
                      disabled={isOpenElsewhere || (isFull && !isChosen)}
                      onChange={() => pick(choice)}
                    />
                    <Glass glass={choice.glass} />
                    <strong>{choice.name}</strong>
                    <span class="beer-pick__facts">
                      {choice.style && <span>{choice.style}</span>}
                      {choice.abv && <span>{choice.abv}</span>}
                      <span>{choice.where}</span>
                      {isOpenElsewhere && <span>In an open tasting</span>}
                      {!isSolo && choice.isMystery && <span>Mystery hides its name</span>}
                    </span>
                  </label>
                </li>
              );
            })}
          </ul>
        </section>
      ))}
      <Bar
        isWide
        left={
          <strong aria-live="polite">
            {chosen.length === 0
              ? "None chosen"
              : isSolo
                ? chosen[0]!.name
                : `${chosen.length} chosen${isFull ? ", the most for one tasting" : ""}`}
          </strong>
        }
        label={isSolo ? "Start tasting" : "Next: set up"}
        disabled={chosen.length === 0}
        next={() => (isSolo ? solo(chosen[0]!.beverageId) : next())}
      >
        {back}
      </Bar>
    </>
  );
}

function SetUp({ choices, set, back, next }: StepProps) {
  const days = useRef<HTMLInputElement>(null);
  return (
    <>
      <ul class="beer-chips" aria-label="Chosen beverages">
        {choices.beers.map(({ key, name, glass }) => (
          <li key={key}>
            <Glass glass={glass} />
            <span>{name}</span>
          </li>
        ))}
      </ul>
      <div class="setting-list">
        <Setting
          title="Live results"
          help="The bars on the big screen move with every answer. Guests see the group on their phones once they have answered a beer."
          isOn={choices.isLive}
          onChange={(isOn) => set("live", isOn)}
        />
        <div class="form">
          <Field
            label="Guests can open their results"
            help="With the same link, after the tasting has ended."
          >
            <select
              value={choices.isTimed ? "days" : "forever"}
              onChange={(event) => set("keep", event.currentTarget.value)}
            >
              <option value="days">For a number of days</option>
              <option value="forever">Until I turn it off</option>
            </select>
          </Field>
          {choices.isTimed && (
            <Field label="Days">
              <input
                ref={days}
                type="number"
                min={1}
                max={36500}
                required
                value={choices.days}
                onChange={(event) => set("days", event.currentTarget.value)}
              />
            </Field>
          )}
        </div>
      </div>
      <p class="muted">The tasting closes by itself after 24 hours.</p>
      <Bar
        left={back}
        label="Next: what guests see"
        next={() => {
          if (days.current && !days.current.reportValidity()) return;
          next();
        }}
      />
    </>
  );
}

const SEES = [
  {
    value: "open",
    title: "Open tasting",
    help: "Guests see each beer’s name, style and strength.",
  },
  {
    value: "blind",
    title: "Blind tasting",
    help: "Guests see “Beer 1”, “Beer 2” and so on. The names appear with the result.",
  },
] as const;

/** Whether guests know what they taste. */
export function OpenOrBlind({
  isBlind,
  onChange,
}: {
  isBlind: boolean;
  onChange: (isBlind: boolean) => void;
}) {
  return (
    <OptionCards
      label="What guests see of the beverage"
      name="identity"
      value={isBlind ? "blind" : "open"}
      options={SEES}
      onChange={(value) => onChange(value === "blind")}
    />
  );
}

function WhatGuestsSee({
  choices,
  set,
  back,
  next,
  isPending,
}: StepProps & { isPending: boolean }) {
  return (
    <>
      <OpenOrBlind isBlind={choices.isBlind} onChange={(isBlind) => set("blind", isBlind)} />
      <div class="setting-list">
        <Setting
          title="BJCP style range"
          help={`A line under each bar marks what is usual for the style.${choices.isBlind ? " In a blind tasting it gives the style away." : ""}`}
          isOn={choices.hasRange}
          onChange={(isOn) => set("range", isOn)}
        />
        <Setting
          title="Recipe hints"
          help="A dot marks what Tapboard expects from the recipe. It can sway guests, and the result no longer counts as tasted blind."
          isOn={choices.hasHints}
          onChange={(isOn) => set("hints", isOn)}
        />
        <Setting
          title="Public result"
          help="The group’s result shows on the beverage’s public Story."
          isOn={choices.isPublic}
          onChange={(isOn) => set("public", isOn)}
        />
      </div>
      <Bar left={back} label="Start tasting" disabled={isPending} next={next} />
    </>
  );
}
