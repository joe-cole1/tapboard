import { useState } from "preact/hooks";
import type {
  CheckedBar,
  CheckedBeer,
  TastingHostView,
  TastingSetting,
} from "../../src/shared/web/admin-parties.ts";
import { capitalize, Glass, ResultBar } from "../shared/TasteBars.tsx";
import { AllAnswers } from "../shared/TasteResult.tsx";
import {
  ActionForm,
  AdminLink,
  Badge,
  Breadcrumb,
  danger,
  primary,
  secondary,
  type FormBindings,
} from "./forms.tsx";
import { Section } from "./parts.tsx";
import {
  api,
  NewerParty,
  Setting,
  ShareWithGuests,
  TASTINGS,
  useNewerParty,
  useSettings,
} from "./party-parts.tsx";
import { OpenOrBlind } from "./StartTasting.tsx";

const counted = (count: number, one: string) => `${count} ${count === 1 ? one : `${one}s`}`;

type Props = FormBindings & { view: TastingHostView; path: string };

/** One tasting: while guests answer, and when its result waits for the host. */
export function TastingHost({ view, path, ...bindings }: Props) {
  const { title, check } = view;
  const isBehind = useNewerParty({ ...bindings, path, view, isHeld: !!check?.canSave });
  return (
    <>
      <Breadcrumb parents={TASTINGS} title={title} />
      <header class="page-header">
        <h1>{check?.canSave ? "Check the result" : title}</h1>
        <p>
          {check
            ? [
                check.canSave && view.beers.length === 1 && title,
                `${counted(view.guests, "guest")} tasted ${view.beers.length === 1 ? "it" : `${view.beers.length} beers`}.`,
                check.canSave && "Nothing is saved yet.",
              ]
                .filter(Boolean)
                .join(check.canSave && view.beers.length === 1 ? " · " : " ")
            : `Started ${view.started}. It closes by itself after 24 hours.`}
        </p>
      </header>
      <p>
        <Badge badge={view.badge} />
      </p>
      <div class="cluster">
        <AdminLink class={check?.canSave ? secondary : primary} href={`${path}/presentation`}>
          Open big screen
        </AdminLink>
        <AdminLink class={secondary} href={view.accessHref}>
          Guests and access
        </AdminLink>
      </div>
      {isBehind && (
        <NewerParty
          text="Someone changed this tasting while you were checking it."
          refresh={bindings.refresh}
        />
      )}
      {check ? (
        <Check
          key={view.status.version}
          beers={check.beers}
          canSave={check.canSave}
          view={view}
          path={path}
          {...bindings}
        />
      ) : (
        <Running view={view} path={path} {...bindings} />
      )}
    </>
  );
}

function Running({ view, path, ...bindings }: Props) {
  const { beers, guests, hasBeer } = view;
  const settings = useSettings(view.settings, { ...bindings, path });
  const setting = (name: TastingSetting) => ({
    isOn: settings.isOn(name),
    onChange: (isOn: boolean) => settings.change(name, isOn),
  });
  return (
    <>
      {view.guest && (
        <ShareWithGuests
          guest={view.guest}
          intro={beers.length === 1 ? undefined : `One code for all ${beers.length} beers.`}
        />
      )}
      <Section
        class="party-section"
        id="tasting-answers"
        title="Answers so far"
        intro={counted(guests, "guest")}
      >
        <ul class="tasting-rows">
          {beers.map(({ position, name, glass, count, note }) => (
            <li class="tasting-row" key={position}>
              <Glass glass={glass} />
              <div>
                <h3>{name}</h3>
                {note && <p class="muted">{note}</p>}
              </div>
              <strong class="tasting-row__count">
                {guests === 0 ? 0 : `${count} of ${guests}`}
              </strong>
            </li>
          ))}
        </ul>
      </Section>
      <Section
        class="party-section"
        id="tasting-settings"
        title="Settings"
        intro="Changes show on the guests’ phones within seconds."
      >
        {settings.error && (
          <p class="error" role="alert">
            {settings.error}
          </p>
        )}
        <OpenOrBlind
          isBlind={!settings.isOn("identity")}
          onChange={(isBlind) => settings.change("identity", !isBlind)}
        />
        <div class="setting-list">
          <Setting
            title="Live results"
            help="On the big screen, and on phones once a guest has answered."
            {...setting("group")}
          />
          {hasBeer && (
            <>
              <Setting
                title="BJCP style range"
                help="A line under each bar marks what is usual for the style."
                {...setting("bjcp")}
              />
              <Setting
                title="Recipe hints"
                help="A dot marks what Tapboard expects from the recipe. Once on, the result no longer counts as tasted blind."
                {...setting("predictions")}
              />
            </>
          )}
          <Setting
            title="Public result"
            help="The group’s result shows on the beverage’s public Story."
            {...setting("public")}
          />
        </div>
      </Section>
      <Section
        class="party-section"
        id="tasting-end"
        title="End the tasting"
        intro="Nobody can answer after this. You check the result before it is saved."
      >
        <ActionForm
          {...bindings}
          action={`${api(path)}/actions/end`}
          label="End tasting"
          submitClass={danger}
          leaves="always"
        />
      </Section>
    </>
  );
}

interface Decision {
  readonly isLeftOut: boolean;
  readonly isGreen: boolean;
  readonly isOpen: boolean;
  /** The step of each tied bar that the host changed. */
  readonly ties: Readonly<Record<string, number>>;
}

function Check({
  beers,
  canSave,
  view,
  path,
  ...bindings
}: Props & { beers: readonly CheckedBeer[]; canSave: boolean }) {
  const isWaiting = (beer: CheckedBeer) => !beer.outcome && beer.count > 0;
  const first = beers.find(isWaiting);
  const [decisions, setDecisions] = useState<Readonly<Record<number, Decision>>>(() =>
    Object.fromEntries(
      beers.map((beer) => [
        beer.position,
        { isLeftOut: false, isGreen: false, isOpen: beer === first, ties: {} },
      ]),
    ),
  );
  const waiting = beers.filter(isWaiting);
  const saving = waiting.filter(({ position }) => !decisions[position]!.isLeftOut);
  const fields: Record<string, string> = { expectedVersion: String(view.status.version) };
  for (const { position, newerTasting } of waiting) {
    const { isLeftOut, isGreen, ties } = decisions[position]!;
    if (isLeftOut) {
      fields[`${position}.left`] = "1";
      continue;
    }
    if (isGreen) fields[`${position}.green`] = "1";
    if (newerTasting) fields[`${position}.newer`] = newerTasting;
    for (const [key, step] of Object.entries(ties)) fields[`${position}.${key}`] = String(step);
  }
  return (
    <>
      <div class="tasting-checks">
        {beers.map((beer) => (
          <BeerCheck
            key={beer.position}
            beer={beer}
            decision={decisions[beer.position]!}
            canDecide={isWaiting(beer)}
            change={(change) =>
              setDecisions((known) => ({
                ...known,
                [beer.position]: { ...known[beer.position]!, ...change },
              }))
            }
          />
        ))}
      </div>
      {canSave && (
        <>
          <p class="muted">Without a decision, the single answers are deleted after 30 days.</p>
          <ActionForm
            {...bindings}
            class="action-bar action-bar--wide"
            action={`${api(path)}/actions/save`}
            label={saving.length === 0 ? "Finish without saving" : "Save result"}
            submitClass={saving.length === 0 ? danger : primary}
            fields={fields}
            leaves="always"
          >
            <strong aria-live="polite">
              {saving.length === 0
                ? "Saves nothing"
                : beers.length === 1
                  ? ""
                  : `Saves ${counted(saving.length, "beer")}`}
            </strong>
          </ActionForm>
        </>
      )}
    </>
  );
}

const SUMMARY = ["bitterness", "body", "finish"];

function summary({ count, bars, words, outcome }: CheckedBeer): string {
  if (count === 0) return "Nobody answered, so there is nothing to save.";
  const tastes = bars.flatMap(({ key, label, stops, step }) =>
    step !== null && SUMMARY.includes(key) ? [`${stops[step]} ${label}`.toLowerCase()] : [],
  );
  return [
    counted(count, "answer"),
    ...(outcome && outcome.href === null ? [] : [capitalize(tastes.join(", "))]),
    words.map(({ word }) => capitalize(word)).join(", "),
  ]
    .filter(Boolean)
    .join(" · ");
}

function BeerCheck({
  beer,
  decision: { isLeftOut, isGreen, isOpen, ties },
  canDecide,
  change,
}: {
  beer: CheckedBeer;
  decision: Decision;
  canDecide: boolean;
  change: (change: Partial<Decision>) => void;
}) {
  const { name, outcome, words } = beer;
  const bars = beer.bars.map((bar) => ({ ...bar, step: ties[bar.key] ?? bar.step }));
  const hasBars = beer.count > 0 && !isLeftOut && !(outcome && outcome.href === null);
  const tied = canDecide ? bars.filter(({ steps }) => steps.length > 1) : [];
  return (
    <section class="tasting-check" aria-label={name}>
      <div class="tasting-row">
        <Glass glass={beer.glass} />
        <div>
          <h2>{name}</h2>
          <p class="muted">
            {isLeftOut
              ? `${counted(beer.count, "answer")} · Left out, so nothing is saved for this beer`
              : summary({ ...beer, bars })}
          </p>
          {outcome && (
            <p>
              {outcome.text}{" "}
              {outcome.href && (
                <AdminLink class="text-link" href={outcome.href}>
                  Open tasting<span class="sr-only"> of {name}</span>
                </AdminLink>
              )}
            </p>
          )}
        </div>
        <span class="cluster">
          {hasBars && (
            <button
              class={secondary}
              type="button"
              aria-expanded={isOpen}
              onClick={() => change({ isOpen: !isOpen })}
            >
              {isOpen ? "Hide bars" : "Show bars"}
              <span class="sr-only"> of {name}</span>
            </button>
          )}
          {canDecide && (
            <button
              class={secondary}
              type="button"
              onClick={() => change({ isLeftOut: !isLeftOut })}
            >
              {isLeftOut ? "Put back" : "Leave out"}
              <span class="sr-only"> {name}</span>
            </button>
          )}
        </span>
      </div>
      {canDecide && !isLeftOut && beer.newerTasting && (
        <p class="warning">
          A newer tasting of this beverage exists. Guests keep seeing that one on its Story.
        </p>
      )}
      {hasBars && isOpen && (
        <div class="tasting-check__result">
          <div class="taste-bars">
            {bars
              .filter(({ step }) => step !== null)
              .map((bar) => (
                <ResultBar key={bar.key} bar={bar} own={bar.step!}>
                  <span class="cluster">
                    {canDecide && bar.steps.length > 1 && (
                      <Badge badge={{ label: "Was a tie", tone: "warning" }} />
                    )}
                    <b class="taste-value">{bar.stops[bar.step!]}</b>
                  </span>
                </ResultBar>
              ))}
          </div>
          {tied.map((bar) => (
            <Tie
              key={bar.key}
              bar={bar}
              isChanged={ties[bar.key] !== undefined}
              choose={(step) => change({ ties: { ...ties, [bar.key]: step } })}
            />
          ))}
          {(words.length > 0 || beer.isWordless) && (
            <div class="cluster">
              <span class="muted">Words</span>
              {beer.isWordless ? (
                <span>Most guests found that none fits.</span>
              ) : (
                <ul class="flavor-notes">
                  {words.map(({ word, count }) => (
                    <li key={word}>
                      {capitalize(word)} · {count}
                    </li>
                  ))}
                </ul>
              )}
            </div>
          )}
          <AllAnswers bars={bars.filter(({ step }) => step !== null)} />
          {canDecide && beer.canBeGreen && (
            <Setting
              title="Still tastes green"
              help="Keeps this result out of Calibration."
              isOn={isGreen}
              onChange={(isOn) => change({ isGreen: isOn })}
            />
          )}
        </div>
      )}
    </section>
  );
}

function Tie({
  bar: { label, stops, steps, step },
  isChanged,
  choose,
}: {
  bar: CheckedBar;
  isChanged: boolean;
  choose: (step: number) => void;
}) {
  return (
    <div class="tasting-tie">
      <p class="muted">
        {label}: the middle was between {stops[steps[0]!]} and {stops[steps.at(-1)!]}.{" "}
        {isChanged ? `You chose ${stops[step!]}.` : `${stops[step!]} is closest to the average.`}
      </p>
      <div class="cluster">
        {steps
          .filter((other) => other !== step)
          .map((other) => (
            <button class={secondary} type="button" key={other} onClick={() => choose(other)}>
              Use {stops[other]} instead<span class="sr-only"> for {label}</span>
            </button>
          ))}
      </div>
    </div>
  );
}
