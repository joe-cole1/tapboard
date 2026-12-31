import { useEffect, useState } from "preact/hooks";
import type {
  CasualForm,
  CasualPage,
  JudgingPage,
  RecoveryPage,
} from "../../src/shared/web/party.ts";
import { Entry, JudgingForm, JudgingReadout } from "../shared/JudgingForm.tsx";
import {
  capitalize,
  Comparison,
  Credit,
  JudgingResult,
  StyleRange,
} from "../shared/PartyResult.tsx";

function Casual({
  form,
  error,
}: {
  readonly form: CasualForm;
  readonly error?: string | null | undefined;
}) {
  const chip = (word: string) => {
    const recipe = form.tinted.includes(word);
    return (
      <label class={recipe ? "taste-chip taste-chip--recipe" : "taste-chip"} key={word}>
        <input
          type="checkbox"
          name={"word_" + word}
          value="1"
          defaultChecked={form.picks.includes(word)}
        />
        <span class="taste-chip__check" aria-hidden="true">
          ✓
        </span>
        <span>{capitalize(word)}</span>
        {recipe && (
          <>
            <span class="taste-dot" aria-hidden="true" />
            <span class="sr-only"> (recipe suggestion)</span>
          </>
        )}
      </label>
    );
  };
  return (
    <>
      {form.facts.length > 0 && <p class="party-facts muted">{form.facts.join(" · ")}</p>}
      <p>Choose the flavors you taste. Unanswered bars are skipped.</p>
      <form
        action={form.path}
        method="post"
        class="form taste-form"
        data-party-draft={form.draftKey ? true : undefined}
        data-draft={form.draftKey}
      >
        <input type="hidden" name="id" value={form.answerId} />
        {form.draftKey && <p class="notice" role="status" data-judging-status hidden />}
        {error && (
          <p class="error" role="alert" tabIndex={-1}>
            {error}
          </p>
        )}
        {form.bars.map((bar) => (
          <fieldset class="taste-axis" key={bar.key}>
            <legend class="sr-only">{bar.label}</legend>
            <div class="taste-line">
              <strong aria-hidden="true">{bar.label}</strong>
              <span class="taste-default muted">
                {bar.selected == null || bar.shown == null ? "Not answered" : ""}
                {bar.shown != null &&
                  (bar.selected == null ? " · " : "") + bar.stops[bar.shown] + " (recipe)"}
              </span>
              {bar.stops.map((stop) => (
                <b class="taste-value" key={stop}>
                  {stop}
                </b>
              ))}
              <button
                type="button"
                class="button button--secondary button--small button--touch"
                data-clear
                hidden
              >
                Clear<span class="sr-only"> {bar.label}</span>
              </button>
            </div>
            <div class="taste-steps">
              {bar.stops.map((stop, index) => (
                <label class="taste-choice" key={stop}>
                  <input
                    type="radio"
                    name={bar.key}
                    value={index}
                    defaultChecked={bar.selected === index}
                  />
                  <span class="sr-only">
                    {stop}
                    {bar.shown === index ? " (recipe)" : ""}
                  </span>
                  <span class="taste-brick">
                    {bar.shown === index && <span class="taste-dot" />}
                  </span>
                </label>
              ))}
            </div>
            <StyleRange bar={bar} />
            <div class="taste-line muted">
              <small>{bar.stops[0]}</small>
              <small>{bar.stops[4]}</small>
            </div>
            {bar.style && (
              <p class="muted taste-range__text">Usual for the style: {bar.style.label}</p>
            )}
            <label class="choice taste-skip">
              <input
                type="radio"
                name={bar.key}
                value="clear"
                defaultChecked={bar.selected == null}
              />{" "}
              Leave unanswered
            </label>
          </fieldset>
        ))}
        <fieldset class="fieldset taste-words" aria-describedby="party-words-hint">
          <legend>Flavor words</legend>
          <p class="muted" id="party-words-hint" aria-live="polite" data-hint>
            Choose up to three.
          </p>
          <div class="cluster">
            {form.suggestions.map(chip)}
            <label class="taste-chip">
              <input type="checkbox" name="none" value="1" defaultChecked={form.none} />
              <span class="taste-chip__check" aria-hidden="true">
                ✓
              </span>
              None of these
            </label>
          </div>
          <details class="taste-more" open={form.extra.some((word) => form.picks.includes(word))}>
            <summary class="button button--secondary button--small button--touch">
              More words
            </summary>
            <label class="field" data-filter hidden>
              Filter words
              <input type="search" />
            </label>
            <div class="cluster">{form.extra.map(chip)}</div>
          </details>
        </fieldset>
        <button class="button button--primary button--touch" type="submit">
          {form.answered ? "Update answer" : "Submit answer"}
        </button>
      </form>
    </>
  );
}

export function Party({ initial }: { readonly initial: CasualPage }) {
  const [party, setParty] = useState(initial);
  const refresh = party.refreshHref;
  useEffect(() => {
    if (!refresh) return;
    let active = true;
    let pending = false;
    const controller = new AbortController();
    const update = async () => {
      if (!active || document.hidden || pending) return;
      pending = true;
      try {
        const response = await fetch(refresh + "?view=results", {
          headers: { accept: "application/json" },
          cache: "no-store",
          signal: controller.signal,
        });
        if (response.ok || response.status === 404) {
          const next = (await response.json()) as CasualPage;
          if (active) setParty(next);
        }
      } catch {
        // The current result and the refresh link remain available.
      } finally {
        pending = false;
      }
    };
    const interval = window.setInterval(() => void update(), 5000);
    const visible = () => void update();
    document.addEventListener("visibilitychange", visible);
    return () => {
      active = false;
      controller.abort();
      window.clearInterval(interval);
      document.removeEventListener("visibilitychange", visible);
    };
  }, [refresh]);
  return (
    <main class="party-page taste-sheet" id="main-content" tabIndex={-1}>
      {party.title !== "Tasting party" && <p class="party-kicker muted">Tasting party</p>}
      <h1>{party.title}</h1>
      {party.form ? (
        <>
          {party.predictions && (
            <ul class="taste-legend" aria-label="What the bars show">
              <li class="taste-legend__item">
                <span class="taste-key taste-brick--chosen" aria-hidden="true" /> You
              </li>
              <li class="taste-legend__item">
                <span class="taste-key taste-chip--recipe" aria-hidden="true">
                  <span class="taste-dot" />
                </span>{" "}
                Marks an engine prediction
              </li>
              {party.style && (
                <li class="taste-legend__item">
                  <span class="taste-range-key" aria-hidden="true" /> Usual for {party.style.name}
                </li>
              )}
            </ul>
          )}
          <Casual form={party.form} error={party.error} />
        </>
      ) : party.comparison ? (
        <>
          <p class="notice" role="status">
            Your answer is in.
          </p>
          <div class="card party-card">
            <p>
              {party.phase === "voting"
                ? "You can edit your answer on this browser until the host ends the party."
                : party.phase === "review"
                  ? "Voting is closed. The host is reviewing the result."
                  : "The host approved the party result."}
            </p>
            {!party.comparison.group && party.phase !== "approved" && (
              <p class="muted">
                {party.immediate
                  ? "Group results need three answers per bar."
                  : "Group results are available after approval."}
              </p>
            )}
            <div class="cluster">
              {party.editHref && (
                <a class="button button--secondary button--touch" href={party.editHref}>
                  Edit my answer
                </a>
              )}
              <a class="button button--touch" href={party.refreshHref ?? location.pathname}>
                Refresh results
              </a>
            </div>
          </div>
          <Comparison title="Your tasting" {...party.comparison} />
        </>
      ) : (
        <div class="card party-card">
          <p>
            {party.title === "Party link not found"
              ? "Check the link or ask your host for it again."
              : party.title === "This tasting party has ended"
                ? "The host has closed voting."
                : "Try the link again in a moment."}
          </p>
        </div>
      )}
      <Credit source={party.style?.source} />
    </main>
  );
}

export function Judging({ party }: { readonly party: JudgingPage }) {
  const { path, editor, result } = party;
  return (
    <main
      class="party-page taste-sheet"
      id="main-content"
      tabIndex={-1}
      data-private-party
      data-party-scope={party.partyScope ?? ""}
    >
      <h1>{party.title ?? "Tasting party"}</h1>
      {party.error && (
        <p class="error" role="alert" tabIndex={-1}>
          {party.error}
        </p>
      )}
      {party.clearDraft && <span data-clear-draft={party.clearDraft} hidden />}
      {party.blocked ? (
        <p>
          This participant session has ended. Return with your recovery link if you still have
          access.
        </p>
      ) : (
        path && (
          <>
            {party.notice && (
              <p class="notice" role="status">
                {party.notice}
              </p>
            )}
            {party.entry && (
              <>
                {party.casual && (
                  <nav class="tabs" aria-label="Evaluation sections">
                    <ul class="tabs__list">
                      {(party.scoring === "open" || party.hasSheet) && (
                        <li>
                          <a
                            class="tabs__link"
                            href={path + "?section=scoring"}
                            aria-current={party.section === "scoring" ? "page" : undefined}
                          >
                            BJCP Scoring{party.hasSheet && " · Saved"}
                          </a>
                        </li>
                      )}
                      <li>
                        <a
                          class="tabs__link"
                          href={path + "?section=casual"}
                          aria-current={party.section === "casual" ? "page" : undefined}
                        >
                          Tasting{party.comparison && " · Saved"}
                        </a>
                      </li>
                    </ul>
                  </nav>
                )}
                <Entry entry={party.entry} />
                {party.scoring === "closed" && !party.hasSheet && <p>Judging is closed.</p>}
              </>
            )}
            {party.section === "casual" ? (
              party.editingCasual && party.casual ? (
                <Casual form={party.casual} />
              ) : party.comparison ? (
                <>
                  <p class="notice" role="status">
                    Your tasting is saved.
                  </p>
                  {party.casualOpen && (
                    <p>
                      <a
                        class="button button--secondary button--touch"
                        href={path + "?section=casual&edit=1"}
                      >
                        Edit my answer
                      </a>
                    </p>
                  )}
                  <Comparison title="Your tasting" {...party.comparison} />
                </>
              ) : (
                <p>Casual voting is closed.</p>
              )
            ) : (
              editor &&
              (party.showScoreForm ? (
                <JudgingForm editor={editor} party={party} path={path + "/scoring"} />
              ) : party.hasSheet ? (
                <>
                  <p class="notice" role="status">
                    {party.scoring === "closed"
                      ? "Scoring is closed."
                      : "Your evaluation is saved."}
                  </p>
                  {party.canScore && (
                    <p>
                      <a class="button button--secondary button--touch" href={path + "?edit=1"}>
                        Edit evaluation
                      </a>
                    </p>
                  )}
                  <JudgingReadout editor={editor} />
                  <p>
                    <a class="text-link" href={path + "/print"}>
                      Print my evaluation
                    </a>
                  </p>
                </>
              ) : null)
            )}
            {party.hasSheet && !party.publicationVersion && (
              <p class="notice">
                Your sheet is saved. Waiting for the host to publish judging results.
              </p>
            )}
            {party.hasSheet && !!party.publicationVersion && !result && (
              <p class="notice">Published results are limited to personal sheets here.</p>
            )}
            {result && <JudgingResult result={result} categories={editor?.scoring.categories} />}
            <section class="party-section">
              <p>
                <a class="text-link" href={path}>
                  Refresh party
                </a>
              </p>
              {party.receipt && (
                <>
                  <p>Receipt #{party.receipt}</p>
                  {!party.showScoreForm && (
                    <p>
                      <button
                        type="button"
                        class="button button--secondary button--touch"
                        data-forget-profile
                        hidden
                      >
                        Clear saved judge profile
                      </button>
                    </p>
                  )}
                  <form method="post" action={path + "/recovery-link"}>
                    <button class="button button--secondary button--touch" name="confirm" value="1">
                      Issue a replacement recovery link
                    </button>
                  </form>
                </>
              )}
              <details class="party-section">
                <summary>Switch participant</summary>
                {party.receipt && (
                  <p>
                    Save your private recovery link before handing this device to the next
                    participant.
                  </p>
                )}
                <form method="post" action={path + "/switch"} data-switch-participant>
                  <button class="button button--secondary button--touch" name="confirm" value="1">
                    Confirm participant switch
                  </button>
                </form>
              </details>
            </section>
          </>
        )
      )}
    </main>
  );
}

export function Recovery({ party }: { readonly party: RecoveryPage }) {
  return (
    <main
      class="party-page taste-sheet"
      id="main-content"
      tabIndex={-1}
      data-private-party
      data-move-from={party.moveDrafts?.from}
      data-move-to={party.moveDrafts?.to}
    >
      {party.clearDraft && <span data-clear-draft={party.clearDraft} hidden />}
      {party.landing ? (
        <>
          <h1>Recover your tasting</h1>
          <form method="post" action="/party/recover" data-redeem>
            <p role="status" data-redeem-status>
              Opening your private recovery link…
            </p>
            <input type="hidden" name="recovery" disabled />
          </form>
        </>
      ) : party.recoveryLink ? (
        <>
          <h1>Your evaluation is saved</h1>
          <p>Receipt #{party.receipt}</p>
          <p>
            Save this private link to return to the tasting or move your session to another device.
          </p>
          <label class="field">
            Private recovery link
            <input data-recovery-link type="text" readOnly value={party.recoveryLink} />
          </label>
          <div class="cluster">
            <button
              type="button"
              class="button button--secondary button--touch"
              data-copy-recovery
              hidden
            >
              Copy recovery link
            </button>
            {party.path && (
              <a class="button button--primary button--touch" href={party.path}>
                Return to tasting
              </a>
            )}
          </div>
          <p role="status" data-copy-status>
            You can select the link and copy it manually.
          </p>
        </>
      ) : (
        <>
          <h1>Recovery unavailable</h1>
          <p role="alert">{party.error}</p>
        </>
      )}
    </main>
  );
}
