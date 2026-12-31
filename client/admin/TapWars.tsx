import { useEffect, useState } from "preact/hooks";
import type {
  AdminTapWar,
  MomentView,
  ShownTapWar,
  TapWarMysterySwitch,
  TapWarsView,
} from "../../src/shared/web/admin-tap-wars.ts";
import { TapWarsBanner } from "../shared/components/TapWarsBanner.tsx";
import {
  ActionForm,
  AdminLink,
  Breadcrumb,
  Field,
  primary,
  secondary,
  Toggle,
  type FormBindings,
} from "./forms.tsx";
import { Section } from "./parts.tsx";
import { AdminView, EVENTS, type PageProps } from "./view.tsx";

const PATH = "/admin/tap-wars";
const API = "/api/admin/tap-wars";
const MYSTERY = "Mystery Tap";

type Pair = readonly [string, string];

const share = (percentage: number | null) => (percentage === null ? "—" : `${percentage}%`);

function Moment({ at }: { at: MomentView }) {
  return <time dateTime={at.datetime}>{at.label}</time>;
}

export function TapWars(page: PageProps) {
  const [pair, setPair] = useState<Pair>(() => {
    const query = new URLSearchParams(page.url.split("?")[1]);
    return [query.get("side1") ?? "", query.get("side2") ?? ""];
  });
  // The server previews the chosen Taps, so a Mystery Tap's name never reaches this page.
  const query = new URLSearchParams({ side1: pair[0], side2: pair[1] });
  return (
    <AdminView<TapWarsView>
      {...page}
      url={`${PATH}?${query.toString()}`}
      resource={`${API}/view`}
      heading="Tap Wars"
      follows={page.api.tapWarChanges}
    >
      {(view, bindings) => <TapWarsPage view={view} pair={pair} setPair={setPair} {...bindings} />}
    </AdminView>
  );
}

function TapWarsPage({
  view,
  pair,
  setPair,
  ...bindings
}: FormBindings & { view: TapWarsView; pair: Pair; setPair: (pair: Pair) => void }) {
  const { current, published, history, eligible, matchup } = view;
  const isPreview = current === null && matchup.banner !== null;
  const banner = isPreview ? matchup.banner : view.publicVisible;
  const warId = current?.id;
  // The Taps chosen for this war are not a choice for the next one.
  useEffect(() => {
    if (warId !== undefined) setPair(["", ""]);
  }, [warId]);
  return (
    <>
      <Breadcrumb parents={[EVENTS]} title="Tap Wars" />
      <header class="page-header">
        <h1>Tap Wars</h1>
        <p>Let guests vote between two Taps.</p>
      </header>
      <Section id="tap-wars-guest-preview-title" title="What guests see">
        {banner ? (
          <>
            <p class="muted">
              {isPreview
                ? "How the banner opens for the two Taps chosen below, at 0 votes. Guests see it once you start the Tap War."
                : "The banner on the public Tapboard, in its current theme. View results opens the same dialog guests get."}
            </p>
            <div
              class="display-preview tap-wars-guest-preview__frame"
              data-tap-wars-guest-preview
              role="group"
              aria-label="Preview of the banner"
            >
              <TapWarsBanner war={banner} />
            </div>
          </>
        ) : (
          <p class="muted">
            Guests don't see a Tap War right now.
            {eligible.length >= 2 && " Choose two Taps below to preview a matchup."}
          </p>
        )}
      </Section>
      {current ? (
        <Current war={current} mystery={view.mystery} canResume={view.canResume} {...bindings} />
      ) : (
        <Start view={view} pair={pair} setPair={setPair} {...bindings} />
      )}
      {published && <Published war={published} {...bindings} />}
      <History wars={history} />
    </>
  );
}

function Current({
  war,
  mystery,
  canResume,
  ...bindings
}: FormBindings & {
  war: ShownTapWar;
  mystery: TapWarMysterySwitch | null;
  canResume: boolean;
}) {
  const unavailable = war.competitors.filter(({ eligible }) => !eligible);
  const action = `${API}/${war.id}/actions`;
  return (
    <Section
      class="tap-wars-current"
      id="tap-wars-current-title"
      title={war.heading.title}
      intro={
        <>
          {war.heading.eyebrow}. Started <Moment at={war.started} />
        </>
      }
      badge={war.heading.badge}
    >
      {war.status === "paused" && (
        <aside class="tap-wars-attention" aria-label="Why voting is paused">
          <strong>Voting is paused until both Taps pour the same beers again.</strong>
          {unavailable.length > 0 && (
            <ul>
              {unavailable.map((side) => (
                <li key={side.side}>
                  Tap {side.tapNumber} — {side.adminBeverageTitle}:{" "}
                  {side.unavailableReason ?? "This Tap changed."}
                </li>
              ))}
            </ul>
          )}
        </aside>
      )}
      <div class="tap-wars-matchup">
        {war.competitors.map((side) => (
          <article key={side.side} class="card tap-wars-competitor" data-war-side={side.side}>
            <p class="eyebrow">
              Side {side.side} · Tap {side.tapNumber}
            </p>
            <h3>{side.adminBeverageTitle}</h3>
            <p class="tap-wars-public-title">Public: {side.publicTitle}</p>
            <dl class="tap-wars-score">
              <div>
                <dt>Votes</dt>
                <dd data-war-count={side.side}>{side.voteCount}</dd>
              </div>
              <div>
                <dt>Share</dt>
                <dd>{share(side.percentage)}</dd>
              </div>
            </dl>
            <div class="tap-wars-competitor__meter">
              <svg viewBox="0 0 100 10" preserveAspectRatio="none" aria-hidden="true">
                <rect
                  data-war-meter={side.side}
                  x="0"
                  y="0"
                  width={side.percentage ?? 0}
                  height="10"
                />
              </svg>
            </div>
          </article>
        ))}
      </div>
      <div class="tap-wars-totals" aria-live="polite">
        <strong>{war.totalVotes}</strong> total {war.voteWord} · {war.leaderLabel}
      </div>
      {mystery && (
        <ActionForm
          {...bindings}
          action={`${action}/mystery`}
          // An unticked switch posts nothing, so the form says "false" for it.
          fields={{ enabled: "false" }}
          label="Save Mystery Tap"
          submitClass={secondary}
          autosave
          disabled={mystery.blockedTapNumber !== null}
        >
          <Toggle
            name="enabled"
            checked={mystery.enabled}
            disabled={mystery.blockedTapNumber !== null}
          >
            Mystery Tap for both Taps
          </Toggle>
          <p class="muted">
            {mystery.blockedTapNumber !== null
              ? `Tap ${mystery.blockedTapNumber} has a different Filled Keg now. Change its Mystery setting on the Tap page.`
              : mystery.enabled
                ? "Guests see “Mystery Tap” instead of either beer. Turning it off also clears both Taps' reveal choices."
                : mystery.onlyTapNumber !== null
                  ? `Only Tap ${mystery.onlyTapNumber} is a Mystery Tap. Turn this on to hide both.`
                  : "Guests see both beers. Turn this on to hide both as Mystery Taps."}
          </p>
        </ActionForm>
      )}
      <div class="cluster">
        {canResume && (
          <ActionForm
            {...bindings}
            leaves="always"
            action={`${action}/resume`}
            label="Resume Tap War"
            class="cluster"
          />
        )}
        <ActionForm
          {...bindings}
          leaves="always"
          action={`${action}/stop`}
          label="Stop Tap War"
          submitClass={secondary}
          class="cluster"
        />
      </div>
    </Section>
  );
}

function Start({
  view,
  pair,
  setPair,
  ...bindings
}: FormBindings & { view: TapWarsView; pair: Pair; setPair: (pair: Pair) => void }) {
  const { eligible, matchup } = view;
  if (eligible.length < 2)
    return (
      <Section class="tap-wars-start" id="tap-wars-start-title" title="Start a Tap War">
        <div class="tap-wars-setup" role="note">
          <strong>You need two Taps with a Filled Keg.</strong>
          <p>Put a Filled Keg on two Taps that are shown on the display.</p>
          <div class="tap-wars-setup__links">
            <AdminLink class={primary} href="/admin/keg-room">
              Open Keg Room
            </AdminLink>
            <AdminLink class={secondary} href="/admin/taps">
              Open Taps
            </AdminLink>
          </div>
        </div>
      </Section>
    );
  // A Tap that can no longer take part leaves the choice, not only the list.
  const [side1, side2] = pair.map((id) =>
    eligible.some(({ assignmentId }) => assignmentId === id) ? id : "",
  ) as [string, string];
  const isReady = matchup.banner !== null && matchup.side1 === side1 && matchup.side2 === side2;
  return (
    <Section
      class="tap-wars-start"
      id="tap-wars-start-title"
      title="Start a Tap War"
      intro="Choose two different Taps that each have a Filled Keg."
    >
      <div class="form tap-wars-start__form" data-tap-wars-pair>
        {[side1, side2].map((chosen, index) => (
          <Field key={index} label={`Side ${index + 1}`}>
            <select
              data-tap-wars-selector={index + 1}
              value={chosen}
              onChange={(event) => {
                const { value } = event.currentTarget;
                setPair(index === 0 ? [value, side2] : [side1, value]);
              }}
            >
              <option value="">Choose a Tap</option>
              {eligible.map(({ assignmentId, tapNumber, preview }) => (
                <option key={assignmentId} value={assignmentId} data-tap-number={tapNumber}>
                  Tap {tapNumber} · {preview?.title ?? MYSTERY}
                </option>
              ))}
            </select>
          </Field>
        ))}
        <p class="error" aria-live="polite" hidden={side1 === "" || side1 !== side2}>
          Choose two different Taps.
        </p>
      </div>
      <ActionForm
        {...bindings}
        leaves="always"
        action={`${API}/actions/start`}
        fields={{ competitor1AssignmentId: side1, competitor2AssignmentId: side2 }}
        label="Start Tap War"
        disabled={!isReady}
      />
    </Section>
  );
}

function Published({ war, ...bindings }: FormBindings & { war: ShownTapWar }) {
  return (
    <Section
      class="tap-wars-published"
      id="tap-wars-published-title"
      title="Published result"
      intro={
        <>
          Visible on the public Tapboard. Completed <Moment at={war.completed} />
        </>
      }
      badge={{ label: "Published" }}
    >
      <p>
        <strong>{war.resultLabel}</strong> · {war.totalVotes} final {war.voteWord}
      </p>
      <div class="tap-wars-result-grid">
        {war.competitors.map((side) => (
          <article key={side.side} class="card">
            <h3>
              Tap {side.tapNumber} · {side.adminBeverageTitle}
            </h3>
            <p>Shown to guests now: {side.publicTitle}</p>
            <p>Shown to guests at the end: {finalTitle(war, side.side)}</p>
            <strong>
              {side.voteCount} · {share(side.percentage)}
            </strong>
          </article>
        ))}
      </div>
      <ActionForm
        {...bindings}
        leaves="always"
        action={`${API}/${war.id}/actions/dismiss`}
        label="Hide result from guests"
        submitClass={secondary}
      />
    </Section>
  );
}

const finalTitle = (war: Omit<AdminTapWar, "competitors">, side: 1 | 2): string =>
  (side === 1 ? war.completionPublicTitleSide1 : war.completionPublicTitleSide2) || MYSTERY;

function History({ wars }: { wars: readonly AdminTapWar[] }) {
  return (
    <Section
      class="tap-wars-history"
      id="tap-wars-history-title"
      title="Tap War history"
      badge={{ label: String(wars.length) }}
    >
      {wars.length === 0 ? (
        <p class="muted">Completed Tap Wars will appear here, newest first.</p>
      ) : (
        <table class="table tap-wars-history-table">
          <caption class="sr-only">Completed Tap Wars, newest first</caption>
          <thead>
            <tr>
              {["Completed", "Matchup", "Final score", "Result"].map((heading) => (
                <th scope="col" key={heading}>
                  {heading}
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {wars.map((war) => (
              <tr key={war.id}>
                <td>
                  <Moment at={war.completed} />
                  <br />
                  <small>
                    Started <Moment at={war.started} />
                  </small>
                </td>
                <td class="table__text" data-label="Matchup">
                  {war.competitors.map((side) => (
                    <div key={side.side}>
                      <strong>Tap {side.tapNumber}</strong> · {side.adminBeverageTitle}
                      <br />
                      <small>Shown to guests as {finalTitle(war, side.side)}</small>
                    </div>
                  ))}
                </td>
                <td data-label="Final score">
                  {war.competitors.map((side) => (
                    <div key={side.side}>
                      Side {side.side}: {side.voteCount} ({share(side.percentage)})
                    </div>
                  ))}
                </td>
                <td class="table__text" data-label="Result">
                  <strong>{war.resultLabel}</strong>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
    </Section>
  );
}
