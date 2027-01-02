import { useEffect, useLayoutEffect, useRef, useState } from "preact/hooks";
import type {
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
import { Credit, JudgingResult } from "../shared/PartyResult.tsx";
import { usePrivatePage } from "./private-page.ts";
import { TasteResult } from "../shared/TasteResult.tsx";
import { TasteForm, Tasting, useUpdates } from "./Tasting.tsx";

type Section = "casual" | "scoring";

interface Failure {
  readonly message: string;
  readonly fields?: Readonly<Record<string, string>> | undefined;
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

const lost = (isKept: boolean): Failure => ({
  isLost: true,
  message:
    "Connection lost. " +
    (!isKept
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

/** Whether an open form keeps what is typed in it as a draft. */
const hasDraft = (page: GuestPage): boolean =>
  page.page === "tasting" ? !!page.party.form : page.page === "judging" && isFormOpen(page.party);

const isFormOpen = (party: JudgingPage): boolean =>
  party.section === "casual"
    ? !!(party.editingCasual && party.casual)
    : !!(party.showScoreForm && party.editor);

const draftKey = (party: JudgingPage, section: Section): string | undefined =>
  section === "casual" ? party.casual?.draftKey : party.scoreDraftKey;

/** Settles the drafts on this device with what the server saved. */
function settle(page: GuestPage): void {
  if (page.page === "party") return;
  if (page.party.clearDraft) remove(page.party.clearDraft);
  const moved = page.page !== "judging" && page.party.moveDrafts;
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

/** The next participant must not find anything of this one, even if the switch's answer is lost. */
function forget(scope: string | undefined): void {
  if (scope) for (const key of keys()) if (key.startsWith(scope)) remove(key);
  writeProfile(null);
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
    const message = initial.page === "judging" && initial.party.error;
    const failure: Failure | undefined = message ? { message } : undefined;
    return { page: initial, failure, count: 0 };
  });
  const [pending, setPending] = useState(false);
  const [connection, setConnection] = useState("");
  const isSending = useRef(false);
  const main = useRef<HTMLElement>(null);
  const { page, failure } = view;

  useEffect(() => {
    const offline = () => setConnection(lost(hasDraft(page)).message);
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
  }, [page]);

  usePrivatePage(main, page.page !== "party");

  useLayoutEffect(() => {
    if (view.count === 0) return;
    const title =
      page.page === "recovery" ? "Private recovery link" : (page.party.title ?? "Judging");
    document.title = title + " · Tapboard";
    const address =
      page.page === "party"
        ? page.party.refreshHref
        : page.page === "tasting"
          ? page.party.address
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
  function refused(
    { code, message, fields, current }: GuestRefusal["error"],
    section?: Section,
  ): boolean {
    const why = { message, fields };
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
    } else if (current?.page === "tasting" && page.page === "tasting" && section) {
      const from = page.party.form?.draftKey;
      const to = current.party.form?.draftKey;
      if (from && from === to) {
        setView((shown) => ({ ...shown, failure: why }));
        return true;
      }
      if (from && to) moveDraft(from, to);
      show(current, why);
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
        main.current!.hidden = true;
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
      ) : page.page === "tasting" ? (
        <Tasting
          key={view.count}
          initial={page.party}
          pending={pending}
          alert={<Alert failure={failure} />}
          status={<FormStatus sender={sender} />}
          send={(path, fields, isForm) => send(path, fields, isForm ? "casual" : undefined)}
          onSwitch={forget}
        />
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
    keep(sheet.keepable(values));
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
      keep(sheet.keepable(values));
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
        errors: sender.failure?.fields,
        status: <FormStatus sender={sender} />,
      }}
    />
  );
}

function Party({ initial, sender }: { readonly initial: CasualPage; readonly sender: Sender }) {
  const [party, setParty] = useState(initial);
  useUpdates(party.refreshHref && party.refreshHref + "?view=results", (reply) =>
    setParty(reply as CasualPage),
  );
  return (
    <>
      <h1>{party.title}</h1>
      {party.form ? (
        <>
          {party.facts && <p class="muted">{party.facts}</p>}
          <TasteForm
            form={party.form}
            usual={party.style}
            pending={sender.pending}
            status={<FormStatus sender={sender} />}
            send={(fields) => sender.send(party.form!.path, fields)}
          />
        </>
      ) : party.comparison ? (
        <>
          <Alert failure={sender.failure} />
          <p class="notice" role="status">
            {party.phase === "voting"
              ? "Your answer is in. You can change it until the host ends the tasting."
              : party.phase === "review"
                ? "Voting has closed. The host is checking the result."
                : "The result is in."}
          </p>
          <TasteResult comparison={party.comparison} usual={party.style}>
            {!party.comparison.group && party.phase !== "approved" && (
              <p class="muted">
                {party.immediate
                  ? "You see the group here once it has answered."
                  : "You see the group here once the host has saved the result."}
              </p>
            )}
          </TasteResult>
          {party.editHref && (
            <p>
              <a class="button button--secondary button--touch" href={party.editHref}>
                Change my answer
              </a>
            </p>
          )}
        </>
      ) : (
        <>
          <Alert failure={sender.failure} />
          <p>
            {party.title === "Link not found"
              ? "Check the link or ask your host for it again."
              : party.title === "This tasting has ended"
                ? "The host has closed voting."
                : "Try the link again in a moment."}
          </p>
        </>
      )}
      <Credit source={party.style?.source} />
    </>
  );
}

function Judging({ party, sender }: { readonly party: JudgingPage; readonly sender: Sender }) {
  const { path, editor, result } = party;
  const [isForgotten, setIsForgotten] = useState(false);
  return (
    <>
      <h1>{party.title ?? "Judging"}</h1>
      {!isFormOpen(party) && <Alert failure={sender.failure} />}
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
                <>
                  {party.facts && <p class="muted">{party.facts}</p>}
                  <TasteForm
                    form={party.casual}
                    usual={party.style}
                    hasReceipt={!!party.receipt}
                    pending={sender.pending}
                    status={<FormStatus sender={sender} />}
                    send={(fields) => sender.send(party.casual!.path, fields, "casual")}
                  />
                </>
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
                        Change my answer
                      </a>
                    </p>
                  )}
                  <TasteResult comparison={party.comparison} usual={party.style} />
                </>
              ) : (
                <p>Voting has closed.</p>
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
                  onClick={() => {
                    forget(party.partyScope);
                    void sender.send(path + "/switch", { confirm: "1" });
                  }}
                >
                  Confirm participant switch
                </button>
              </details>
            </section>
            {party.entry && <Credit format={party.entry.format} />}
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
        <h1>Return to your answers</h1>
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
      <h1>Your answers are saved</h1>
      {party.receipt && <p>Receipt #{party.receipt}</p>}
      <p>
        Open this private link on another device to go on there, or keep it to come back later.
        Don’t share it: whoever opens it goes on as you, and this device is signed out.
      </p>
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
            Back to my answers
          </a>
        )}
      </div>
      <p role="status">{copied}</p>
    </>
  );
}
