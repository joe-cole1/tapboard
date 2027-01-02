import type {
  PartyBar,
  PartyPresentationView,
  PartyReview,
  PartyStatus,
  PartyView,
} from "../../src/shared/web/admin-parties.ts";
import { Credit, JudgingResult } from "../shared/PartyResult.tsx";
import { capitalize } from "../shared/TasteBars.tsx";
import { TasteResult } from "../shared/TasteResult.tsx";
import {
  ActionForm,
  AdminLink,
  Badge,
  Breadcrumb,
  danger,
  secondary,
  Toggle,
  type FormBindings,
} from "./forms.tsx";
import { Section } from "./parts.tsx";
import {
  api,
  FullScreen,
  NewerParty,
  ShareWithGuests,
  TASTINGS,
  useFullScreen,
  useNewerParty,
} from "./party-parts.tsx";
import { useWhileShown } from "./view.tsx";

/** A tasting from before one could have several beers, or that also has judging. */
export function OlderParty({
  view,
  path,
  ...bindings
}: FormBindings & { view: PartyView; path: string }) {
  const { beverage, status, review, isScoring } = view;
  const isDeciding = review !== null && (review.canApprove || review.canReject);
  const isBehind = useNewerParty({ ...bindings, path, view, isHeld: isDeciding });
  return (
    <>
      <Breadcrumb parents={TASTINGS} title={beverage.name} />
      <header class="page-header">
        <h1>{beverage.name}</h1>
        <p>Tasting</p>
      </header>
      <div class="cluster">
        <Badge badge={view.badge} />
        <AdminLink class={secondary} href={`${path}/presentation`}>
          Open big screen
        </AdminLink>
        {view.related && (
          <AdminLink class={secondary} href={view.related.href}>
            {view.related.label}
          </AdminLink>
        )}
      </div>
      <p class="muted">{view.settings.join(" · ")}</p>
      {isBehind && (
        <NewerParty
          text="This tasting changed while you were reviewing it."
          refresh={bindings.refresh}
        />
      )}
      {view.guest && <ShareWithGuests guest={view.guest} />}
      {review ? (
        <Review review={review} status={status} path={path} {...bindings} />
      ) : (
        <>
          <Section class="party-section" id="party-answer-count" title="Answers received">
            <p class="party-count" aria-live="polite" aria-atomic="true">
              <strong>{status.count}</strong>
            </p>
          </Section>
          <Section
            class="party-section"
            id="party-end-heading"
            title="End the tasting"
            intro={
              isScoring
                ? "End the tasting alone, or end judging with it."
                : "Nobody can answer after this. You check the result before it is saved."
            }
          >
            <div class="cluster">
              {isScoring && (
                <ActionForm
                  {...bindings}
                  action={`${api(path)}/actions/end`}
                  label="End tasting only"
                  fields={{ section: "casual" }}
                  submitClass={secondary}
                  leaves="always"
                />
              )}
              <ActionForm
                {...bindings}
                action={`${api(path)}/actions/end`}
                label={isScoring ? "End tasting and judging" : "End tasting"}
                submitClass={danger}
                leaves="always"
              />
            </div>
          </Section>
        </>
      )}
    </>
  );
}

function Review({
  review,
  status,
  path,
  ...bindings
}: FormBindings & { review: PartyReview; status: PartyStatus; path: string }) {
  const { canApprove, outcome } = review;
  const isFirst = status.version === null;
  const version = isFirst ? {} : { expectedVersion: String(status.version) };
  const answers = (
    <>
      {review.bars.map((bar) => (
        <Bar key={bar.key} bar={bar} canPick={canApprove} />
      ))}
      {(review.words.length > 0 || review.isWordless) && (
        <section class="party-bar">
          <h3>Top flavor words</h3>
          {review.isWordless ? (
            <p>None of these got more picks than any word.</p>
          ) : (
            <ul class="flavor-notes">
              {review.words.map(({ word, count }) => (
                <li key={word}>
                  {capitalize(word)} · {count}
                </li>
              ))}
            </ul>
          )}
        </section>
      )}
    </>
  );
  return (
    <>
      <Section
        class="party-section"
        id="party-review-heading"
        title="Check the result"
        intro={review.closed}
      >
        {outcome && (
          <p class="notice">
            {outcome.text}
            {outcome.href && (
              <>
                {" "}
                <AdminLink class="text-link" href={outcome.href}>
                  Open tasting
                </AdminLink>
              </>
            )}
          </p>
        )}
        {review.problem && <p class="warning">{review.problem}</p>}
        {isFirst && review.canReject && (
          <p class="muted">Without a decision, the single answers are deleted after 30 days.</p>
        )}
        {canApprove && review.newerTasting && (
          <p class="warning">A newer tasting already exists. Guests keep seeing that one.</p>
        )}
        {status.count === 0 ? null : canApprove ? (
          <ActionForm
            {...bindings}
            class="form party-review"
            action={`${api(path)}/actions/approve`}
            label="Save result"
            fields={{ ...version, ...(review.newerTasting ? { newer: review.newerTasting } : {}) }}
            leaves="always"
          >
            {answers}
            <Toggle name="green">
              Still tastes green
              <small>Keeps this result out of Calibration.</small>
            </Toggle>
          </ActionForm>
        ) : (
          <div class="form party-review">{answers}</div>
        )}
      </Section>
      {review.canReject && (
        <Section class="party-section" id="party-reject-heading" title="Save nothing">
          <details class="disclosure">
            <summary>
              {isFirst ? "Leave this out and delete the single answers" : "Leave this out"}
            </summary>
            <ActionForm
              {...bindings}
              action={`${api(path)}/actions/reject`}
              label="Leave out"
              submitClass={danger}
              fields={version}
              leaves="always"
            >
              <Toggle name="confirm" required>
                {isFirst ? "Permanently delete the single answers" : "Save nothing of this tasting"}
              </Toggle>
            </ActionForm>
          </details>
        </Section>
      )}
    </>
  );
}

const STOPS = [0, 1, 2, 3, 4];

function Bar({ bar, canPick }: { bar: PartyBar; canPick: boolean }) {
  const [middle, other] = canPick ? bar.choices : [];
  return (
    <section class={other ? "party-bar party-bar--tie" : "party-bar"}>
      <div class="party-bar__head">
        <h3>{bar.label}</h3>
        {middle && !other && <strong>{middle.label}</strong>}
      </div>
      {middle && !other && (
        <div class="taste-steps" aria-hidden="true">
          {STOPS.map((stop) => (
            <span
              key={stop}
              class={stop === middle.stop ? "taste-brick taste-brick--chosen" : "taste-brick"}
            />
          ))}
        </div>
      )}
      {bar.total === 0 && <p class="muted">Nobody answered this bar.</p>}
      {bar.counts.length > 0 && (
        <ul class="party-spread">
          {bar.counts.map(({ label, count }) => (
            <li key={label}>
              {count} of {bar.total} said {label}
            </li>
          ))}
        </ul>
      )}
      {other && (
        <fieldset class="fieldset">
          <legend>The middle answers tie. The one closest to the average is filled in.</legend>
          {bar.choices.map(({ stop, label }) => (
            <label class="choice" key={stop}>
              <input
                type="radio"
                name={bar.key}
                value={stop}
                defaultChecked={stop === bar.suggested}
                required
              />{" "}
              {label}
            </label>
          ))}
        </fieldset>
      )}
    </section>
  );
}

/** The same for a screen that guests can see, and for a judging session. */
export function OlderPresentation({
  view,
  refresh,
}: {
  view: PartyPresentationView;
  refresh: () => void;
}) {
  useWhileShown(refresh);
  const isFull = useFullScreen();
  const { join, title, name, facts, comparison } = view;
  const counts = (
    <div aria-live="polite">
      {facts.map((fact, index) => (
        <p key={index} class={index === 0 ? "party-presentation__count" : "muted"}>
          {fact}
        </p>
      ))}
    </div>
  );
  return (
    <>
      {title !== name && <p class="muted">{name}</p>}
      <h1>{title}</h1>
      {join ? (
        <div class="party-presentation__join">
          <img src={join.qr} alt={`Scan to join the ${name.replace("Tasting", "tasting")}`} />
          <div>
            <h2>Scan to join</h2>
            <p>
              <a class="text-link" href={join.link}>
                Open the guest page
              </a>
            </p>
            {counts}
          </div>
        </div>
      ) : (
        counts
      )}
      {view.message && <p class="notice">{view.message}</p>}
      {comparison && (
        <section class="party-section stack" aria-label="Result of the tasting">
          <TasteResult comparison={comparison} hasOwn={false} />
        </section>
      )}
      {view.result && <JudgingResult result={view.result} categories={view.categories} />}
      <div class="cluster party-section">
        {!isFull && (
          <AdminLink class={secondary} href={view.backHref}>
            Close
          </AdminLink>
        )}
        <FullScreen isFull={isFull} />
      </div>
      {view.styleSource && <Credit source={view.styleSource} />}
    </>
  );
}
