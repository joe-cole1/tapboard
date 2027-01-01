import { useEffect, useLayoutEffect, useRef, useState } from "preact/hooks";
import type {
  CasualForm,
  CasualPage,
  GuestPage,
  GuestRefusal,
  GuestReply,
  JudgeEditor,
  JudgingPage,
  RecoveryPage,
} from "../../src/shared/web/party.ts";
import { actionKey } from "../shared/action-key.ts";
import {
  isFields,
  isStored,
  keys,
  read,
  remove,
  write,
  writeProfile,
  type Fields,
} from "../shared/drafts.ts";
import { useSheet } from "../shared/judging-sheet.ts";
import { Entry, JudgingForm, JudgingReadout } from "../shared/JudgingForm.tsx";
import {
  capitalize,
  Comparison,
  Credit,
  JudgingResult,
  StyleRange,
} from "../shared/PartyResult.tsx";

type Section = "casual" | "scoring";

interface Failure {
  readonly message: string;
  readonly isLost?: boolean;
}

/** What the page that is open gives to the forms on it. */
interface Sender {
  readonly pending: boolean;
  readonly failure: Failure | undefined;
  /** What the browser last said about the connection. */
  readonly connection: string;
  /** Resolves to true when the same form is still open after the server refused it. */
  readonly send: (path: string, fields: Fields, section?: Section) => Promise<boolean>;
}

const lost = (hasDraft: boolean): Failure => ({
  isLost: true,
  message:
    "Connection lost. " +
    (!hasDraft
      ? "Try again."
      : isStored()
        ? "Your draft is saved on this device."
        : "Keep this page open. This browser does not store your draft."),
});

async function post(path: string, fields: Fields): Promise<GuestReply | GuestRefusal> {
  const response = await fetch(path, {
    method: "POST",
    headers: { accept: "application/json", "content-type": "application/json" },
    body: JSON.stringify(fields),
    signal: AbortSignal.timeout(20_000),
  });
  return (await response.json()) as GuestReply | GuestRefusal;
}

const draftKey = (party: JudgingPage, section: Section): string | undefined =>
  section === "casual" ? party.casual?.draftKey : party.scoreDraftKey;

/** Settles the drafts on this device with what the server saved. */
function settle(page: GuestPage): void {
  if (page.page === "party") return;
  if (page.party.clearDraft) remove(page.party.clearDraft);
  const moved = page.page === "recovery" && page.party.moveDrafts;
  if (!moved) return;
  for (const key of keys()) {
    if (!key.startsWith(moved.from)) continue;
    const target = moved.to + key.slice(moved.from.length);
    // The original stays if this browser's storage cannot be written.
    if (read(target) !== null || write(target, read(key))) remove(key);
  }
}

/** Goes on with what was typed, as a change to the newer sheet. */
function moveDraft(from: string, to: string): void {
  const draft = read(from);
  if (typeof draft === "object" && draft !== null) {
    const id = "submissionId" in draft ? "submissionId" : "id";
    write(to, { ...draft, [id]: actionKey() });
  }
  remove(from);
}

/** The private pages and the older tasting parties, with the forms on them. */
export function Guest({
  initial,
  recovery,
}: {
  readonly initial: GuestPage;
  /** The private token that came with a recovery link. */
  readonly recovery: string;
}) {
  const [view, setView] = useState(() => {
    settle(initial);
    const message = initial.page !== "recovery" && initial.party.error;
    const failure: Failure | undefined = message ? { message } : undefined;
    return { page: initial, failure, count: 0 };
  });
  const [pending, setPending] = useState(false);
  const [connection, setConnection] = useState("");
  const isSending = useRef(false);
  const main = useRef<HTMLElement>(null);
  const { page, failure } = view;
  const isPrivate = page.page !== "party";
  const conceal = () => {
    main.current!.hidden = true;
  };

  useEffect(() => {
    const offline = () => setConnection(lost(true).message);
    const online = () => {
      setConnection("Connection restored. Submit again when ready.");
      setView((shown) => (shown.failure?.isLost ? { ...shown, failure: undefined } : shown));
    };
    window.addEventListener("offline", offline);
    window.addEventListener("online", online);
    return () => {
      window.removeEventListener("offline", offline);
      window.removeEventListener("online", online);
    };
  }, []);

  // A shared phone's page cache must not show a participant's sheet again.
  useEffect(() => {
    if (!isPrivate) return;
    const restored = (event: PageTransitionEvent) => {
      if (!event.persisted) return;
      conceal();
      window.location.reload();
    };
    window.addEventListener("pagehide", conceal);
    window.addEventListener("pageshow", restored);
    return () => {
      window.removeEventListener("pagehide", conceal);
      window.removeEventListener("pageshow", restored);
    };
  }, [isPrivate]);

  useLayoutEffect(() => {
    if (view.count === 0) return;
    const title =
      page.page === "recovery" ? "Private recovery link" : (page.party.title ?? "Tasting party");
    document.title = title + " · Tapboard";
    const address =
      page.page === "party"
        ? page.party.refreshHref
        : page.page === "judging" && page.party.path
          ? page.party.path + "?section=" + page.party.section
          : page.party.path;
    if (address) history.replaceState(null, "", address);
    window.scrollTo(0, 0);
    main.current!.focus();
  }, [view.count]);

  const show = (next: GuestPage, why?: Failure) => {
    settle(next);
    setConnection("");
    setView(({ count }) => ({ page: next, failure: why, count: count + 1 }));
  };

  /** Whether the same form stays open. */
  function refused({ code, message, current }: GuestRefusal["error"], section?: Section): boolean {
    const why = { message };
    if (code === "party.recovery_unavailable")
      show({ page: "recovery", party: { error: message } });
    else if (current?.page === "party" && !current.party.form) show(current, why);
    else if (current?.page === "judging" && page.page === "judging" && section) {
      const next = { ...current.party, section };
      const from = draftKey(page.party, section);
      const to = draftKey(next, section);
      if (next.blocked || !(section === "casual" ? next.casualOpen : next.canScore))
        show({ page: "judging", party: next }, why);
      else if (from && to && from !== to) {
        moveDraft(from, to);
        const open = section === "casual" ? { editingCasual: true } : { showScoreForm: true };
        show({ page: "judging", party: { ...next, ...open } }, why);
      } else {
        setView((shown) => ({ ...shown, failure: why }));
        return true;
      }
    } else setView((shown) => ({ ...shown, failure: why }));
    return false;
  }

  async function send(path: string, fields: Fields, section?: Section): Promise<boolean> {
    if (isSending.current) return false;
    isSending.current = true;
    setPending(true);
    let isOpen = false;
    try {
      const reply = await post(path, fields);
      if ("redirect" in reply) {
        // The next participant must not find anything of this one.
        if (page.page === "judging" && page.party.partyScope) {
          for (const key of keys()) if (key.startsWith(page.party.partyScope)) remove(key);
          writeProfile(null);
        }
        conceal();
        window.location.replace(reply.redirect);
        return false;
      }
      if ("error" in reply) isOpen = refused(reply.error, section);
      else show(reply);
    } catch {
      setView((shown) => ({ ...shown, failure: lost(section !== undefined) }));
    }
    isSending.current = false;
    setPending(false);
    return isOpen;
  }

  const sender: Sender = { pending, failure, connection, send };
  return (
    <main
      ref={main}
      class="party-page taste-sheet"
      id="main-content"
      tabIndex={-1}
      // What is typed after a form was sent would be lost when its answer replaces the page.
      inert={pending}
    >
      {page.page === "party" ? (
        <Party key={view.count} initial={page.party} sender={sender} />
      ) : page.page === "judging" ? (
        <Judging key={view.count} party={page.party} sender={sender} />
      ) : (
        <Recovery party={page.party} token={recovery} sender={sender} />
      )}
    </main>
  );
}

function Alert({ failure }: { readonly failure: Failure | undefined }) {
  const element = useRef<HTMLParagraphElement>(null);
  useEffect(() => element.current?.focus(), [failure]);
  return (
    failure && (
      <p ref={element} class="error" role="alert" tabIndex={-1}>
        {failure.message}
      </p>
    )
  );
}

function FormStatus({ sender }: { readonly sender: Sender }) {
  return (
    <>
      {sender.connection && (
        <p class="notice" role="status">
          {sender.connection}
        </p>
      )}
      <Alert failure={sender.failure} />
    </>
  );
}

interface Taste {
  readonly id: string;
  /** Each bar's stop, or "clear". */
  readonly stops: Readonly<Record<string, string>>;
  readonly words: readonly string[];
  readonly none: boolean;
}

function openTaste(form: CasualForm): Taste {
  // A draft has a list of the checked values under each name.
  const draft = (form.draftKey && read(form.draftKey)) as Record<string, string[]> | "" | null;
  const checked = (name: string, saved: string | undefined) =>
    draft && Array.isArray(draft[name]) ? draft[name][0] : saved;
  return {
    // An older party names the answer itself. Otherwise the ID names one submission.
    id: (draft && draft.id?.toString()) || (form.draftKey ? actionKey() : form.answerId),
    stops: Object.fromEntries(
      form.bars.map(({ key, selected }) => [key, checked(key, selected?.toString()) ?? "clear"]),
    ),
    words: [...form.suggestions, ...form.extra].filter((word) =>
      checked("word_" + word, form.picks.includes(word) ? "1" : undefined),
    ),
    none: !!checked("none", form.none ? "1" : undefined),
  };
}

function keepTaste(form: CasualForm, taste: Taste): void {
  if (!form.draftKey) return;
  write(form.draftKey, {
    id: taste.id,
    ...Object.fromEntries(Object.entries(taste.stops).map(([key, stop]) => [key, [stop]])),
    ...Object.fromEntries(
      [...form.suggestions, ...form.extra].map((word) => [
        "word_" + word,
        taste.words.includes(word) ? ["1"] : [],
      ]),
    ),
    none: taste.none ? ["1"] : [],
  });
}

function Casual({
  form,
  sender,
  hasReceipt,
}: {
  readonly form: CasualForm;
  readonly sender: Sender;
  readonly hasReceipt?: boolean;
}) {
  const [taste, setTaste] = useState(() => openTaste(form));
  const [isExtraOpen] = useState(() => form.extra.some((word) => taste.words.includes(word)));
  const [filter, setFilter] = useState("");
  const change = (next: Partial<Taste>) => {
    const changed = { ...taste, ...next };
    setTaste(changed);
    keepTaste(form, changed);
  };
  const submit = async () => {
    keepTaste(form, taste);
    const fields: Fields = { id: taste.id, ...taste.stops };
    for (const word of taste.words) fields["word_" + word] = "1";
    if (taste.none) fields.none = "1";
    const isOpen = await sender.send(form.path, fields, form.draftKey ? "casual" : undefined);
    if (isOpen && hasReceipt) change({ id: actionKey() });
  };
  const chip = (word: string) => {
    const recipe = form.tinted.includes(word);
    const isPicked = taste.words.includes(word);
    return (
      <label
        class={recipe ? "taste-chip taste-chip--recipe" : "taste-chip"}
        key={word}
        hidden={form.extra.includes(word) && !isPicked && !word.includes(filter)}
      >
        <input
          type="checkbox"
          name={"word_" + word}
          checked={isPicked}
          onChange={(event) => {
            if (isPicked) change({ words: taste.words.filter((other) => other !== word) });
            else if (taste.words.length < 3) change({ words: [...taste.words, word], none: false });
            else event.currentTarget.checked = false;
          }}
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
        class="form taste-form"
        onSubmit={(event) => {
          event.preventDefault();
          void submit();
        }}
      >
        {form.bars.map((bar) => {
          const stop = taste.stops[bar.key]!;
          return (
            <fieldset class="taste-axis" key={bar.key}>
              <legend class="sr-only">{bar.label}</legend>
              <div class="taste-line">
                <strong aria-hidden="true">{bar.label}</strong>
                <span class="taste-default muted">
                  {bar.selected == null || bar.shown == null ? "Not answered" : ""}
                  {bar.shown != null &&
                    (bar.selected == null ? " · " : "") + bar.stops[bar.shown] + " (recipe)"}
                </span>
                {bar.stops.map((label) => (
                  <b class="taste-value" key={label}>
                    {label}
                  </b>
                ))}
                <button
                  type="button"
                  class="button button--secondary button--small button--touch"
                  hidden={stop === "clear"}
                  onClick={(event) => {
                    event.currentTarget.form
                      ?.querySelector<HTMLInputElement>(`[name="${bar.key}"]:checked`)
                      ?.focus();
                    change({ stops: { ...taste.stops, [bar.key]: "clear" } });
                  }}
                >
                  Clear<span class="sr-only"> {bar.label}</span>
                </button>
              </div>
              <div class="taste-steps">
                {bar.stops.map((label, index) => (
                  <label class="taste-choice" key={label}>
                    <input
                      type="radio"
                      name={bar.key}
                      checked={stop === String(index)}
                      onChange={() =>
                        change({ stops: { ...taste.stops, [bar.key]: String(index) } })
                      }
                    />
                    <span class="sr-only">
                      {label}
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
            </fieldset>
          );
        })}
        <fieldset class="fieldset taste-words" aria-describedby="party-words-hint">
          <legend>Flavor words</legend>
          <p class="muted" id="party-words-hint" aria-live="polite">
            {taste.words.length < 3
              ? "Choose up to three."
              : "That’s three. Tap one again to remove it."}
          </p>
          <div class="cluster">
            {form.suggestions.map(chip)}
            <label class="taste-chip">
              <input
                type="checkbox"
                name="none"
                checked={taste.none}
                onChange={() => change(taste.none ? { none: false } : { none: true, words: [] })}
              />
              <span class="taste-chip__check" aria-hidden="true">
                ✓
              </span>
              None of these
            </label>
          </div>
          <details class="taste-more" open={isExtraOpen}>
            <summary class="button button--secondary button--small button--touch">
              More words
            </summary>
            <label class="field">
              Filter words
              <input
                type="search"
                onInput={(event) => setFilter(event.currentTarget.value.toLowerCase().trim())}
              />
            </label>
            <div class="cluster">{form.extra.map(chip)}</div>
          </details>
        </fieldset>
        <FormStatus sender={sender} />
        <button
          class="button button--primary button--touch"
          type="submit"
          disabled={sender.pending}
        >
          {form.answered ? "Update answer" : "Submit answer"}
        </button>
      </form>
    </>
  );
}

function Scoring({
  editor,
  party,
  path,
  sender,
}: {
  readonly editor: JudgeEditor;
  readonly party: JudgingPage;
  readonly path: string;
  readonly sender: Sender;
}) {
  const key = party.scoreDraftKey!;
  const [kept] = useState(() => {
    const draft = read(key);
    return isFields(draft) ? draft : undefined;
  });
  const submissionId = useRef(kept?.submissionId ?? actionKey());
  const keep = (values: Fields) => {
    write(key, { ...values, submissionId: submissionId.current });
  };
  const sheet = useSheet(editor, kept, keep);
  const submit = async () => {
    const values = sheet.typed();
    keep(values);
    const isOpen = await sender.send(
      path + "/scoring",
      {
        ...values,
        ...Object.fromEntries((party.setupFields ?? []).map(({ key, value }) => [key, value])),
        submissionId: submissionId.current,
        expectedRevision: String(editor.revision),
      },
      "scoring",
    );
    // A first sheet keeps its ID, because only that one can recover a lost answer.
    if (isOpen && party.receipt) {
      submissionId.current = actionKey();
      keep(values);
    }
  };
  return (
    <JudgingForm
      editor={sheet.editor}
      allowGuess={party.allowGuess}
      control={{
        ...sheet.control,
        submit: () => void submit(),
        pending: sender.pending,
        status: <FormStatus sender={sender} />,
      }}
    />
  );
}

function Party({ initial, sender }: { readonly initial: CasualPage; readonly sender: Sender }) {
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
    <>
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
          <Casual form={party.form} sender={sender} />
        </>
      ) : party.comparison ? (
        <>
          <Alert failure={sender.failure} />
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
          <Alert failure={sender.failure} />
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
    </>
  );
}

function Judging({ party, sender }: { readonly party: JudgingPage; readonly sender: Sender }) {
  const { path, editor, result } = party;
  const [isForgotten, setIsForgotten] = useState(false);
  const isFormOpen =
    party.section === "casual"
      ? party.editingCasual && party.casual
      : party.showScoreForm && editor;
  return (
    <>
      <h1>{party.title ?? "Tasting party"}</h1>
      {!isFormOpen && <Alert failure={sender.failure} />}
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
                <Casual form={party.casual} sender={sender} hasReceipt={!!party.receipt} />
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
                <Scoring editor={editor} party={party} path={path} sender={sender} />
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
                  Refresh this page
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
                        onClick={() => {
                          writeProfile(null);
                          setIsForgotten(true);
                        }}
                      >
                        {isForgotten ? "Saved judge profile cleared" : "Clear saved judge profile"}
                      </button>
                    </p>
                  )}
                  <button
                    type="button"
                    class="button button--secondary button--touch"
                    onClick={() => void sender.send(path + "/recovery-link", { confirm: "1" })}
                  >
                    Issue a replacement recovery link
                  </button>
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
                <button
                  type="button"
                  class="button button--secondary button--touch"
                  onClick={() => void sender.send(path + "/switch", { confirm: "1" })}
                >
                  Confirm participant switch
                </button>
              </details>
            </section>
          </>
        )
      )}
    </>
  );
}

function Recovery({
  party,
  token,
  sender,
}: {
  readonly party: RecoveryPage;
  readonly token: string;
  readonly sender: Sender;
}) {
  const link = useRef<HTMLInputElement>(null);
  const [copied, setCopied] = useState("You can select the link and copy it manually.");
  const isComplete = /^[A-Za-z0-9_-]{43}$/u.test(token);
  const redeem = () => void sender.send("/party/recover", { recovery: token });
  useEffect(() => {
    if (party.landing && isComplete) redeem();
  }, []);
  const copy = async () => {
    try {
      await navigator.clipboard.writeText(link.current!.value);
      setCopied("Recovery link copied.");
    } catch {
      link.current!.focus();
      link.current!.select();
      setCopied("Copy the selected recovery link manually.");
    }
  };
  if (party.landing)
    return (
      <>
        <h1>Return to your evaluation</h1>
        <Alert failure={sender.failure} />
        {sender.failure ? (
          <button type="button" class="button button--primary button--touch" onClick={redeem}>
            Try again
          </button>
        ) : (
          <p role="status">
            {isComplete
              ? "Opening your private recovery link…"
              : "Open the complete recovery link you saved after submitting."}
          </p>
        )}
      </>
    );
  if (!party.recoveryLink)
    return (
      <>
        <h1>Recovery unavailable</h1>
        <p role="alert">{party.error}</p>
      </>
    );
  return (
    <>
      <h1>Your evaluation is saved</h1>
      <p>Receipt #{party.receipt}</p>
      <p>Save this private link to come back later or to continue on another device.</p>
      <label class="field">
        Private recovery link
        <input ref={link} type="text" readOnly value={party.recoveryLink} />
      </label>
      <div class="cluster">
        <button
          type="button"
          class="button button--secondary button--touch"
          onClick={() => void copy()}
        >
          Copy recovery link
        </button>
        {party.path && (
          <a class="button button--primary button--touch" href={party.path}>
            Return to my evaluation
          </a>
        )}
      </div>
      <p role="status">{copied}</p>
    </>
  );
}
