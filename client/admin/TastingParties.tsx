import { useEffect, useRef, useState } from "preact/hooks";
import type {
  GuestLink,
  PartyBar,
  PartyPresentationView,
  PartyReview,
  PartyServing,
  PartyStartView,
  PartyStatus,
  PartyView,
} from "../../src/shared/web/admin-parties.ts";
import { actionKey } from "../shared/action-key.ts";
import { Choice } from "../shared/components/Choice.tsx";
import { capitalize, Comparison, Credit, JudgingResult } from "../shared/PartyResult.tsx";
import {
  ActionForm,
  AdminLink,
  Badge,
  Breadcrumb,
  danger,
  Field,
  secondary,
  Toggle,
  type FormBindings,
} from "./forms.tsx";
import { isJudgingAddress } from "./navigation.ts";
import { Copy, Section } from "./parts.tsx";
import { PartyTable } from "./PartyTable.tsx";
import { AdminRequestError } from "./session.ts";
import { EntryFields, StyleChoice } from "./SoloJudging.tsx";
import { AdminView, EVENTS, useWhileShown, type PageProps } from "./view.tsx";

export const PARTIES = "/admin/tasting-parties";
export const api = (path: string) => path.replace("/admin", "/api/admin");

export const TASTINGS = [EVENTS, { label: "Tastings", href: "/admin/tastings" }];
export const JUDGING = [EVENTS, { label: "BJCP Judging", href: "/admin/judging" }];

/** Starting a party or a judging session, one party, and what guests see of it on a screen. */
export function TastingParties(opened: PageProps) {
  // A choice made here is only in the address, also when the page opens again after a lock.
  const [url, setUrl] = useState(location.pathname + location.search);
  const page = { ...opened, url, resource: `${api(opened.path)}/view` };
  if (page.path === PARTIES)
    return (
      <AdminView<PartyStartView>
        {...page}
        heading={isJudgingAddress(url) ? "Start a judging session" : "Start a tasting party"}
        isLive={false}
      >
        {(view, bindings) => <Start view={view} choose={setUrl} {...bindings} />}
      </AdminView>
    );
  if (page.path.endsWith("/presentation"))
    return (
      <AdminView<PartyPresentationView> {...page} heading="Presentation" isLive={false}>
        {(view, { refresh }) => <Presentation view={view} refresh={refresh} />}
      </AdminView>
    );
  return (
    <AdminView<PartyView> {...page} heading="Tasting party" isLive={false}>
      {(view, bindings) => <Party view={view} path={page.path} {...bindings} />}
    </AdminView>
  );
}

function Start({
  view,
  choose,
  ...bindings
}: FormBindings & { view: PartyStartView; choose: (url: string) => void }) {
  const [isReady, setIsReady] = useState(false);
  const { beverage, judging, servings, parties } = view;
  const canStart = view.hasAddress && servings.some(({ openHref }) => openHref === null);
  return (
    <>
      <Breadcrumb parents={judging ? JUDGING : TASTINGS} title={beverage.name} />
      <header class="page-header">
        <h1>{judging ? "Start a judging session" : "Start a tasting party"}</h1>
        <p>{beverage.name}</p>
      </header>
      <p>
        Guests join with a link or QR code.{" "}
        {judging
          ? "Scoring closes when you close it, or after 24 hours."
          : "Voting closes after 24 hours."}
      </p>
      {view.isInsecure && (
        <p class="warning">
          This installation uses HTTP. Anyone able to monitor the network can read session and
          recovery credentials sent over HTTP. Use HTTPS on shared networks when possible.
        </p>
      )}
      {!view.hasAddress && (
        <p class="warning">Configure Tapboard’s external origin before guests can join.</p>
      )}
      {judging && canStart && (
        <section class="form" aria-label="Style">
          <p>Tapboard implements BJCP scoring independently, for tasting and education.</p>
          <StyleChoice
            setup={judging}
            ready={setIsReady}
            choose={({ format, styleId }) => {
              const query = new URLSearchParams({
                beverage: beverage.id,
                structured: "1",
                format,
                styleId,
              });
              const next = `${PARTIES}?${query.toString()}`;
              history.replaceState(history.state, "", next);
              choose(next);
            }}
          />
        </section>
      )}
      {servings.map((serving) => (
        <Section
          key={serving.fillId}
          class="party-section"
          id={`party-serving-${serving.fillId || "off-tap"}`}
          title={serving.label}
        >
          {serving.openHref !== null ? (
            <p>
              <AdminLink class={secondary} href={serving.openHref}>
                {judging ? "Open current session" : "Open current party"}
              </AdminLink>
            </p>
          ) : (
            view.hasAddress &&
            (!judging || judging.style) && (
              <StartForm
                {...bindings}
                view={view}
                serving={serving}
                isReady={!judging || isReady}
              />
            )
          )}
        </Section>
      ))}
      {parties.length > 0 && (
        <Section
          class="party-section"
          id="parties-heading"
          title={judging ? "Sessions with this beverage" : "Parties with this beverage"}
        >
          <PartyTable
            parties={parties}
            caption={judging ? "Judging sessions" : "Tasting parties"}
            answers={judging ? "Scoresheets" : "Answers"}
          />
        </Section>
      )}
    </>
  );
}

function StartForm({
  view,
  serving,
  isReady,
  ...bindings
}: FormBindings & { view: PartyStartView; serving: PartyServing; isReady: boolean }) {
  // A retry names the same party, so an answer that got lost never starts a second one.
  const [id] = useState(actionKey);
  const { judging, retentionDays } = view;
  return (
    <ActionForm
      {...bindings}
      action={`/api${PARTIES}/actions/start`}
      label={judging ? "Start judging session" : "Start party"}
      disabled={!isReady}
      leaves="always"
      fields={{
        id,
        beverage: view.beverage.id,
        fill: serving.fillId,
        ...(judging ? { structured: "1", format: judging.format, styleId: judging.style!.id } : {}),
      }}
    >
      {judging ? (
        <>
          <Identity serving={serving} help={serving.fillId && STAYS_VISIBLE} />
          <Field
            label="Blind judging"
            help="Judges never see engine predictions. Blind judging also hides the name and details until the results are published."
          >
            <select name="blind">
              <option value="1">On</option>
              <option value="0">Off</option>
            </select>
          </Field>
          <Toggle name="hostOptOut">I am not judging this session</Toggle>
          <EntryFields setup={judging} />
        </>
      ) : (
        <CasualFields view={view} serving={serving} />
      )}
      <Retention days={retentionDays} />
      <p class="muted">These choices are fixed once the {judging ? "session" : "party"} starts.</p>
    </ActionForm>
  );
}

const STAYS_VISIBLE = "Hiding the name here leaves it visible on the tap display and Story.";

function Identity({
  serving,
  help,
  change,
}: {
  serving: PartyServing;
  help: string;
  change?: (isShown: boolean) => void;
}) {
  const area = useRef<HTMLDivElement>(null);
  const read = () => {
    const toggle = area.current?.querySelector("input");
    if (toggle) change?.(toggle.checked);
  };
  // A draft from before a lock comes back without an event. The same goes for the fields below.
  useEffect(read);
  if (serving.isMystery) return <p class="muted">Mystery hides the drink’s name and details.</p>;
  return (
    <div ref={area} onChange={read}>
      <Toggle name="identity" checked>
        Show the name and details
        {help && <small>{help}</small>}
      </Toggle>
    </div>
  );
}

function CasualFields({ view, serving }: { view: PartyStartView; serving: PartyServing }) {
  const [hasPredictions, setHasPredictions] = useState(false);
  const [hasName, setHasName] = useState(!serving.isMystery);
  const predictions = useRef<HTMLDivElement>(null);
  const readPredictions = () =>
    setHasPredictions(predictions.current?.querySelector("input")?.checked ?? false);
  useEffect(readPredictions);
  const help = [
    serving.fillId && STAYS_VISIBLE,
    view.isBeer ? "When predictions are hidden, guests see only the beer name if shown." : "",
  ];
  return (
    <>
      <Identity
        serving={serving}
        help={help.filter((text) => text !== "").join(" ")}
        change={setHasName}
      />
      {view.isBeer &&
        (serving.hidesFlavor ? (
          <p class="muted">Mystery hides the flavor profile, so engine predictions are hidden.</p>
        ) : (
          <div ref={predictions} onChange={readPredictions}>
            <Toggle name="predictions">Show engine predictions</Toggle>
          </div>
        ))}
      {view.hasStyle && !serving.isMystery && (
        <Toggle name="bjcp" disabled={!hasPredictions || !hasName}>
          Show BJCP style bands
          <small>Requires engine predictions and the beer’s name and details to be shown.</small>
        </Toggle>
      )}
      {serving.hidesFlavor ? (
        <p class="muted">
          Mystery hides the flavor profile, so guests can’t see live group results.
        </p>
      ) : (
        <Toggle name="group">
          Show group results immediately
          <small>
            Guests who have answered can compare with the group before voting closes. Otherwise they
            see the group result after approval.
          </small>
        </Toggle>
      )}
    </>
  );
}

function Retention({ days }: { days: number | null }) {
  const [isTimed, setIsTimed] = useState(false);
  const access = useRef<HTMLSelectElement>(null);
  const read = () => setIsTimed(access.current!.value === "timed");
  useEffect(read);
  return (
    <>
      <Field label="Guest result access">
        <select ref={access} name="retention" onChange={read}>
          <Choice value="default" selected>
            Use default · {days ? `${days} days after closure` : "Until revoked"}
          </Choice>
          <option value="forever">Until revoked</option>
          <option value="timed">Expire after a number of days</option>
        </select>
      </Field>
      <div hidden={!isTimed}>
        <Field label="Days after voting closes">
          <input
            name="retentionDays"
            type="number"
            min={1}
            max={36500}
            required
            disabled={!isTimed}
            defaultValue={String(days ?? 90)}
          />
        </Field>
      </div>
    </>
  );
}

/** The guest link, its copy button and its QR code. */
export function ShareWithGuests({ guest }: { guest: GuestLink }) {
  return (
    <Section class="party-section" id="party-share-title" title="Share with guests">
      <div class="party-share">
        <div data-copy-group>
          <Field label="Guest link">
            <input type="url" readOnly value={guest.link} />
          </Field>
          <Copy value={guest.link} text="Copy link" label="Copy link" />
        </div>
        <img src={guest.qr} alt="QR code for the guest link" />
      </div>
    </Section>
  );
}

/**
 * Notices that a party changed. Its page follows by itself, except where the host has something
 * open to read or decide: then it returns true, and the host loads the change.
 */
export function useNewerParty({
  api: client,
  path,
  view,
  isHeld,
  refresh,
}: Pick<FormBindings, "api" | "refresh"> & {
  path: string;
  view: { readonly status: PartyStatus };
  isHeld: boolean;
}): boolean {
  const [newer, setNewer] = useState<object>();
  const shown = useRef(view);
  shown.current = view;
  const isPending = useRef(false);
  useWhileShown(() => {
    if (isPending.current) return;
    isPending.current = true;
    client
      .get<PartyStatus>(`${api(path)}/status`)
      .then((status) => {
        // The page can have been read again since this was asked.
        if (shown.current !== view) return;
        if (JSON.stringify(status) === JSON.stringify(view.status)) return;
        if (isHeld) setNewer(view);
        else refresh();
      })
      .catch((failure: unknown) => {
        if (failure instanceof AdminRequestError && failure.status === 404) refresh();
      })
      .finally(() => {
        isPending.current = false;
      });
  });
  return newer === view;
}

export function NewerParty({ text, refresh }: { text: string; refresh: () => void }) {
  return (
    <div class="notice cluster">
      <span role="status">{text}</span>
      <button class={secondary} type="button" onClick={refresh}>
        Show the latest
      </button>
    </div>
  );
}

function Party({ view, path, ...bindings }: FormBindings & { view: PartyView; path: string }) {
  const { beverage, status, review, isScoring } = view;
  const isDeciding = review !== null && (review.canApprove || review.canReject);
  const isBehind = useNewerParty({ ...bindings, path, view, isHeld: isDeciding });
  return (
    <>
      <Breadcrumb parents={TASTINGS} title={beverage.name} />
      <header class="page-header">
        <h1>{beverage.name}</h1>
        <p>Tasting party</p>
      </header>
      <div class="cluster">
        <Badge badge={view.badge} />
        <AdminLink class={secondary} href={`${path}/presentation`}>
          Open presentation
        </AdminLink>
        {view.related && (
          <AdminLink class={secondary} href={view.related.href}>
            {view.related.label}
          </AdminLink>
        )}
        <AdminLink class={secondary} href={`${PARTIES}?beverage=${beverage.id}`}>
          All parties with this beverage
        </AdminLink>
      </div>
      <p class="muted">{view.settings.join(" · ")}</p>
      {isBehind && (
        <NewerParty
          text="This party changed while you were reviewing it."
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
            title="End voting"
            intro={
              isScoring
                ? "Close casual voting separately, or end judging with it."
                : "Close voting and review the answers before publishing."
            }
          >
            <div class="cluster">
              {isScoring && (
                <ActionForm
                  {...bindings}
                  action={`${api(path)}/actions/end`}
                  label="Close casual voting"
                  fields={{ section: "casual" }}
                  submitClass={secondary}
                  leaves="always"
                />
              )}
              <ActionForm
                {...bindings}
                action={`${api(path)}/actions/end`}
                label={isScoring ? "End all voting" : "End voting"}
                submitClass={secondary}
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
            <p>None of these received more picks than any word.</p>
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
        title="Party review"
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
          <p class="muted">
            Individual answers expire 30 days after voting ends if no decision has been made.
          </p>
        )}
        {canApprove && review.newerTasting && (
          <p class="warning">
            A newer tasting already exists. Guests will keep seeing that tasting after approval.
          </p>
        )}
        {status.count === 0 ? null : canApprove ? (
          <ActionForm
            {...bindings}
            class="form party-review"
            action={`${api(path)}/actions/approve`}
            label="Approve tasting"
            fields={{ ...version, ...(review.newerTasting ? { newer: review.newerTasting } : {}) }}
            leaves="always"
          >
            {answers}
            <Toggle name="green">
              Still tastes green
              <small>Green party tastings stay out of Calibration.</small>
            </Toggle>
          </ActionForm>
        ) : (
          <div class="form party-review">{answers}</div>
        )}
      </Section>
      {review.canReject && (
        <Section class="party-section" id="party-reject-heading" title="Reject result">
          <details class="disclosure">
            <summary>
              {isFirst ? "Reject this result and delete individual answers" : "Reject this result"}
            </summary>
            <ActionForm
              {...bindings}
              action={`${api(path)}/actions/reject`}
              label="Reject result"
              submitClass={danger}
              fields={version}
              leaves="always"
            >
              <Toggle name="confirm" required>
                {isFirst ? "Permanently delete the individual answers" : "Confirm rejection"}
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
      {bar.total < 3 && <p class="muted">Skipped. A bar needs at least three answers.</p>}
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
          <legend>Pick one of the two middle answers</legend>
          {bar.choices.map(({ stop, label }) => (
            <label class="choice" key={stop}>
              <input type="radio" name={bar.key} value={stop} required /> {label}
            </label>
          ))}
        </fieldset>
      )}
    </section>
  );
}

function FullScreen({ isFull }: { isFull: boolean }) {
  if (!document.fullscreenEnabled) return null;
  return (
    <button
      class={secondary}
      type="button"
      onClick={() =>
        // The presentation also works in the browser window.
        void (
          isFull ? document.exitFullscreen() : document.documentElement.requestFullscreen()
        ).catch(() => undefined)
      }
    >
      {isFull ? "Exit full screen" : "Full screen"}
    </button>
  );
}

function Presentation({ view, refresh }: { view: PartyPresentationView; refresh: () => void }) {
  useWhileShown(refresh);
  const [isFull, setIsFull] = useState(document.fullscreenElement !== null);
  useEffect(() => {
    const change = () => setIsFull(document.fullscreenElement !== null);
    document.addEventListener("fullscreenchange", change);
    return () => document.removeEventListener("fullscreenchange", change);
  }, []);
  const { join, title, kind, facts } = view;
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
      {title !== kind && <p class="party-kicker muted">{kind}</p>}
      <h1>{title}</h1>
      {join ? (
        <div class="party-presentation__join">
          <img src={join.qr} alt={`Scan to join the ${kind.replace("Tasting", "tasting")}`} />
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
      {view.comparison && <Comparison title="Party result" {...view.comparison} />}
      {view.result && <JudgingResult result={view.result} categories={view.categories} />}
      <div class="cluster party-section">
        {!isFull && (
          <AdminLink class={secondary} href={view.backHref}>
            Close presentation
          </AdminLink>
        )}
        <FullScreen isFull={isFull} />
      </div>
      {view.styleSource && <Credit source={view.styleSource} />}
    </>
  );
}
