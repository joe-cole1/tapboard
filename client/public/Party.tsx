import { useEffect, useState } from "preact/hooks";
import type {
  CasualForm,
  CasualPage,
  JudgingPage,
  PartyComparison,
  RecoveryPage,
} from "../../src/shared/web/party.ts";
import { Entry, JudgingForm, JudgingReadout } from "../shared/JudgingForm.tsx";

function capitalize(word: string) {
  return (word[0]?.toUpperCase() ?? "") + word.slice(1);
}

function StyleRange({
  bar,
}: {
  readonly bar: {
    readonly stops: readonly string[];
    readonly style?: { readonly first: number; readonly last: number } | undefined;
  };
}) {
  const range = bar.style;
  if (!range) return null;
  return (
    <div class="taste-steps taste-range" aria-hidden="true">
      {bar.stops.map((stop, index) => (
        <span
          key={stop}
          class={
            index < range.first || index > range.last
              ? ""
              : index < range.last
                ? "taste-range__segment taste-range__segment--join"
                : "taste-range__segment"
          }
        />
      ))}
    </div>
  );
}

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

function Words({
  title,
  words,
}: {
  readonly title: string;
  readonly words: readonly string[] | null | undefined;
}) {
  if (!words) return null;
  return (
    <div>
      <h3 class="flavor-profile__title">{title}</h3>
      {words.length ? (
        <ul class="flavor-notes">
          {words.map((word) => (
            <li key={word}>{capitalize(word)}</li>
          ))}
        </ul>
      ) : (
        <p>None of these</p>
      )}
    </div>
  );
}

function Comparison({ bars, group, words, approved }: PartyComparison) {
  const groupLabel = approved ? "Party result" : "Group median";
  return (
    <section class="card party-card party-comparison" aria-labelledby="party-comparison-title">
      <h2 id="party-comparison-title" class="flavor-profile__title">
        Your tasting
      </h2>
      {group && !approved && <p class="muted">Provisional group results</p>}
      {bars.length > 0 && (
        <ul class="taste-legend" aria-label="What the bars show">
          {bars.some((bar) => bar.choice !== undefined) && (
            <li class="taste-legend__item">
              <span class="taste-key taste-brick--chosen" aria-hidden="true" /> Your choice
            </li>
          )}
          {bars.some((bar) => bar.result) && (
            <li class="taste-legend__item">
              <span class="taste-key party-group-marker" aria-hidden="true" /> {groupLabel}
            </li>
          )}
          {bars.some((bar) => bar.style) && (
            <li class="taste-legend__item">
              <span class="taste-range-key" aria-hidden="true" /> Usual for the style
            </li>
          )}
        </ul>
      )}
      {bars.map((bar) => (
        <section class="flavor-result" key={bar.label}>
          <div class="taste-line">
            <h3>{bar.label}</h3>
            {bar.result && <span class="muted">{bar.result.count} answers</span>}
          </div>
          <div class="taste-steps" aria-hidden="true">
            {bar.stops.map((stop, index) => (
              <span
                key={stop}
                class="taste-brick"
                data-own-stop={index === bar.choice}
                data-group-stop={bar.result?.stops.some((value) => value === index) ?? false}
              />
            ))}
          </div>
          <StyleRange bar={bar} />
          <div class="taste-line muted">
            <small>{bar.stops[0]}</small>
            <small>{bar.stops.at(-1)}</small>
          </div>
          <ul class="party-bar-values">
            {bar.choice !== undefined && (
              <li>
                <strong>Your choice</strong> · {bar.stops[bar.choice]}
              </li>
            )}
            {bar.result && (
              <li>
                <strong>{groupLabel}</strong> ·{" "}
                {bar.result.stops.map((stop) => bar.stops[stop]).join(" or ")}
              </li>
            )}
            {bar.style && (
              <li>
                <strong>Usual for the style</strong> · {bar.style.label}
              </li>
            )}
          </ul>
          {bar.result?.spread && (
            <details class="disclosure">
              <summary>Show {bar.label} spread</summary>
              <ul class="party-spread">
                {bar.result.spread.map((count, index) =>
                  count ? (
                    <li key={index}>
                      {count} of {bar.result?.count} said {bar.stops[index]}
                    </li>
                  ) : null,
                )}
              </ul>
            </details>
          )}
        </section>
      ))}
      <Words title="Your flavor words" words={words} />
      <Words title="Group flavor words" words={group?.words} />
    </section>
  );
}

function Credit({ source }: { readonly source?: string | undefined }) {
  const guidelines = "https://www.bjcp.org/bjcp-style-guidelines/";
  return (
    <footer class="party-credit">
      <p class="muted taste-credit">
        Style reference <a href={source ?? guidelines}>BJCP 2021 Beer Style Guidelines</a>.
      </p>
      <p class="muted taste-credit">
        Used with permission. Copyright 2021, Beer Judge Certification Program, Inc. Current
        guidelines are available at <a href={guidelines}>bjcp.org</a>.
      </p>
    </footer>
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
          <Comparison {...party.comparison} />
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
                  <Comparison {...party.comparison} />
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
            {result && (
              <section class="card party-section" aria-label="Judging result">
                <p>
                  <strong>
                    {result.headline} / 50 · {result.classification}
                  </strong>
                </p>
                <p>
                  {result.count} accepted {result.count === 1 ? "sheet" : "sheets"}
                </p>
                {result.wideSpread && <p>Judges’ scores differ by more than seven points.</p>}
                <dl>
                  {result.consensus !== null && (
                    <>
                      <dt>Agreed consensus</dt>
                      <dd>{result.consensus}</dd>
                    </>
                  )}
                  <dt>Arithmetic average</dt>
                  <dd>{result.average.toFixed(2)}</dd>
                  {Object.entries(result.categories).map(([key, value]) => {
                    const category = editor?.scoring.categories.find(
                      (category) => category.key === key,
                    );
                    return (
                      <div key={key}>
                        <dt>
                          {category?.label ??
                            (key === "overall" ? "Overall Impression" : capitalize(key))}
                        </dt>
                        <dd>{value.toFixed(2)}</dd>
                      </div>
                    );
                  })}
                </dl>
              </section>
            )}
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
