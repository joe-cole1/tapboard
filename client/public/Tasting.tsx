import type { ComponentChildren } from "preact";
import { useEffect, useState } from "preact/hooks";
import type { CasualForm, GuestPage, TastingPage } from "../../src/shared/web/party.ts";
import { actionKey } from "../shared/action-key.ts";
import { read, write, type Fields } from "../shared/drafts.ts";
import { Glass, TasteBar, TasteKey } from "../shared/TasteBars.tsx";
import { Credit } from "../shared/PartyResult.tsx";
import { TasteResult } from "../shared/TasteResult.tsx";
import { TasteWords } from "../shared/TasteWords.tsx";

/** Asks every few seconds, while the page is visible, for what has changed. */
export function useUpdates(address: string | undefined, receive: (reply: unknown) => void): void {
  useEffect(() => {
    if (!address) return;
    let isPending = false;
    const controller = new AbortController();
    const update = async () => {
      if (document.hidden || isPending) return;
      isPending = true;
      try {
        const response = await fetch(address, {
          headers: { accept: "application/json" },
          cache: "no-store",
          signal: controller.signal,
        });
        if (response.status === 200 || response.status === 404) {
          const reply = (await response.json()) as unknown;
          if (!controller.signal.aborted) receive(reply);
        }
      } catch {
        // What the page shows stays until the next answer.
      }
      isPending = false;
    };
    const ask = () => void update();
    const interval = window.setInterval(ask, 5000);
    document.addEventListener("visibilitychange", ask);
    return () => {
      controller.abort();
      window.clearInterval(interval);
      document.removeEventListener("visibilitychange", ask);
    };
  }, [address]);
}

interface Taste {
  readonly id: string;
  /** Each bar's step, or "clear". */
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

/** The bars and words that a guest answers. */
export function TasteForm({
  form,
  usual,
  position,
  hasReceipt,
  pending,
  status,
  send,
}: {
  readonly form: CasualForm;
  /** The style whose usual range the bars show. */
  readonly usual?: TastingPage["style"];
  /** The beer of a tasting. */
  readonly position?: number | undefined;
  readonly hasReceipt?: boolean | undefined;
  readonly pending: boolean;
  readonly status: ComponentChildren;
  readonly send: (fields: Fields) => Promise<boolean>;
}) {
  const [taste, setTaste] = useState(() => openTaste(form));
  const change = (next: Partial<Taste>) => {
    const changed = { ...taste, ...next };
    setTaste(changed);
    keepTaste(form, changed);
  };
  const submit = async () => {
    keepTaste(form, taste);
    const fields: Fields = { id: taste.id, ...taste.stops };
    if (position !== undefined) fields.beer = String(position);
    for (const word of taste.words) fields["word_" + word] = "1";
    if (taste.none) fields.none = "1";
    if ((await send(fields)) && hasReceipt) change({ id: actionKey() });
  };
  const answered = form.bars.filter(({ key }) => taste.stops[key] !== "clear").length;
  return (
    <form
      class="taste-form"
      onSubmit={(event) => {
        event.preventDefault();
        void submit();
      }}
    >
      <p class="muted">Skip what you can’t tell. Tap a chosen step again to clear it.</p>
      <TasteKey hasHint={form.bars.some(({ shown }) => shown != null)} usual={usual?.name} />
      <div class="taste-bars">
        {form.bars.map((bar) => {
          const stop = taste.stops[bar.key]!;
          return (
            <TasteBar
              key={bar.key}
              bar={bar}
              name={bar.key}
              hint={bar.shown}
              choice={stop === "clear" ? null : Number(stop)}
              onChoose={(choice) =>
                change({ stops: { ...taste.stops, [bar.key]: choice?.toString() ?? "clear" } })
              }
            />
          );
        })}
      </div>
      <TasteWords form={form} picked={taste.words} isNone={taste.none} onChange={change} />
      <div class="taste-send">
        {status}
        <span class="muted">
          {answered} of {form.bars.length} bars
        </span>
        <button class="button button--primary button--touch" type="submit" disabled={pending}>
          {form.answered ? "Save changes" : "Submit"}
        </button>
      </div>
    </form>
  );
}

/** One beer of a tasting, with the way to the others. */
export function Tasting({
  initial,
  pending,
  alert,
  status,
  send,
  onSwitch,
}: {
  readonly initial: TastingPage;
  readonly pending: boolean;
  /** Why the last form was refused, for a page without that form. */
  readonly alert: ComponentChildren;
  readonly status: ComponentChildren;
  readonly send: (path: string, fields: Fields, isForm?: boolean) => Promise<boolean>;
  /** Forgets what this device keeps of the guest. */
  readonly onSwitch: (scope: string) => void;
}) {
  const [party, setParty] = useState(initial);
  const { path, beers = [], count = 0, form, comparison, phase, style } = party;
  useUpdates(party.address && `${party.address}&seen=${party.version!}`, (reply) => {
    const next = reply as GuestPage;
    if (next.page === "tasting") setParty(next.party);
  });
  useEffect(() => {
    document.title = party.title + " · Tapboard";
  }, [party.title]);
  if (!path)
    return (
      <>
        <h1>{party.title}</h1>
        {alert}
        <p>Your access to this tasting has ended.</p>
      </>
    );
  const current = beers.find(({ position }) => position === party.position);
  const left = beers.filter((beer) => beer.isOpen && !beer.isAnswered);
  const next = left.find(({ position }) => position > party.position!) ?? left[0];
  const canSwitch = !form && !!party.isKnown && beers.some(({ isOpen }) => isOpen);
  const nameOf = ({ name, position }: (typeof beers)[number]) => name ?? `Beer ${position}`;
  return (
    <>
      {beers.length > 1 && (
        <nav aria-label="Beers of this tasting">
          <ul class="beer-strip">
            {beers.map((beer) => (
              <li key={beer.position}>
                <a
                  href={`${path}?beer=${beer.position}`}
                  aria-current={beer.position === party.position ? "page" : undefined}
                >
                  {beer.glass ? <Glass glass={beer.glass} /> : <b>{beer.position}</b>}
                  <span class="beer-strip__name">
                    {beer.isAnswered ? (
                      <span class="beer-strip__done">✓ Done</span>
                    ) : (
                      `Beer ${beer.position}`
                    )}
                    {beer.name && <span class="sr-only">, {beer.name}</span>}
                  </span>
                </a>
              </li>
            ))}
          </ul>
        </nav>
      )}
      <header class="beer-head">
        {beers.length === 1 && current?.glass && <Glass glass={current.glass} />}
        <div>
          <h1>{party.title}</h1>
          {party.facts && <p class="muted">{party.facts}</p>}
        </div>
      </header>
      {form ? (
        <TasteForm
          // Without cookies, each reply names another draft, and what is typed must stay.
          key={`${party.position}-${party.isKnown}`}
          form={form}
          usual={style}
          position={party.position}
          hasReceipt={party.isKnown}
          pending={pending}
          status={status}
          send={(fields) => send(form.path, fields, true)}
        />
      ) : (
        <>
          {alert}
          {comparison ? (
            <>
              <p class="notice" role="status">
                {phase === "approved"
                  ? "The result is in."
                  : phase === "review"
                    ? "Voting has closed. The host is checking the result."
                    : phase === "dropped"
                      ? "Voting has closed. No result was saved for this beer."
                      : "Your answer is in."}
              </p>
              <TasteResult comparison={comparison} usual={style}>
                {(phase === "voting" || phase === "review") && (
                  <p class="muted">
                    {party.isLive
                      ? `${count} ${count === 1 ? "guest has" : "guests have"} answered. This updates by itself.`
                      : "You see the group here once the host has saved the result."}
                  </p>
                )}
              </TasteResult>
            </>
          ) : (
            <p class="notice" role="status">
              Voting has closed for this beer.
            </p>
          )}
          {next ? (
            <a class="button button--primary button--touch" href={`${path}?beer=${next.position}`}>
              Next beer: {nameOf(next)}
            </a>
          ) : (
            phase === "voting" &&
            beers.length > 1 && <p>That was the last one. You have tasted them all.</p>
          )}
          <div class="cluster">
            {phase === "voting" && comparison && (
              <a
                class="button button--secondary button--touch"
                href={`${path}?beer=${party.position}&edit=1`}
              >
                Change my answer
              </a>
            )}
            {canSwitch && (
              <button
                type="button"
                class="button button--secondary button--touch"
                aria-describedby="new-participant-help"
                onClick={() => {
                  onSwitch(party.partyScope!);
                  void send(path + "/switch", { confirm: "1" });
                }}
              >
                New participant
              </button>
            )}
          </div>
        </>
      )}
      <footer class="taste-foot">
        {canSwitch && (
          <p class="muted" id="new-participant-help">
            Passing this phone on? “New participant” starts fresh. Your answers stay in, but this
            phone can no longer change them.
          </p>
        )}
        {party.isKnown && (
          <p>
            <button
              type="button"
              class="text-link"
              onClick={() => void send(path + "/recovery-link", { confirm: "1" })}
            >
              Continue on another device
            </button>
          </p>
        )}
        {style && <Credit source={style.source} />}
      </footer>
    </>
  );
}
