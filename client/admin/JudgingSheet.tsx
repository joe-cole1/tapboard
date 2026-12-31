import { useEffect, useRef, useState } from "preact/hooks";
import type { JudgeEditor } from "../../src/shared/web/party.ts";
import { JudgingForm } from "../shared/JudgingForm.tsx";
import { secondary, useAction, type ActionReply, type FormBindings } from "./forms.tsx";
import { actionKey } from "./session.ts";
import {
  openDraft,
  readDraft,
  readProfile,
  removeDraft,
  sentAs,
  writeDraft,
  writeProfile,
  type Fields,
} from "./sheet-drafts.ts";

const isProfile = (name: string) =>
  ["displayName", "realName", "bjcpId", "email", "judgeStatus", "otherCredentials"].includes(
    name,
  ) || name.startsWith("qualification.");

type SheetProps = Omit<FormBindings, "done"> & {
  editor: JudgeEditor;
  action: string;
  /** Names this sheet on the device. The revision it starts from is added to it. */
  draft: string;
  /** The submissions that the server stored for this sheet. */
  saves: readonly string[];
  /** What is sent along with the sheet itself. */
  fields?: Readonly<Record<string, string>>;
};

/**
 * A scoresheet to fill in. What is typed stays on the device until it is saved or discarded. A
 * newer revision never replaces the open one by itself: the judge chooses.
 */
export function JudgingSheet({ editor, saved, ...props }: SheetProps) {
  const [opened, setOpened] = useState({ editor, count: 0 });
  /** The latest revision when this page's own save went through: the one after it is that save. */
  const saving = useRef<number | undefined>(undefined);
  const open = () => setOpened(({ count }) => ({ editor, count: count + 1 }));
  const isNewer = editor.revision > opened.editor.revision;
  useEffect(() => {
    if (saving.current === undefined || editor.revision <= saving.current) return;
    saving.current = undefined;
    open();
  });
  return (
    <Sheet
      key={opened.count}
      {...props}
      editor={opened.editor}
      latest={isNewer ? editor.revision : undefined}
      open={open}
      saved={async (reply) => {
        saving.current = editor.revision;
        await saved(reply);
      }}
    />
  );
}

function Sheet({
  api,
  revision,
  refresh,
  saved,
  editor,
  latest,
  open,
  action,
  draft: name,
  saves,
  fields,
}: SheetProps & { latest: number | undefined; open: () => void }) {
  const key = `${name}:${editor.revision}`;
  const [kept] = useState(() => openDraft(name, editor.revision, saves));
  const [start] = useState(() => {
    const profile = readProfile();
    const hasProfile = Object.keys(profile).length > 0;
    return {
      hasProfile,
      editor: {
        ...editor,
        fields: { ...profile, ...(hasProfile ? { remember: "1" } : {}), ...kept?.values },
      },
    };
  });
  const { categories } = editor.scoring;
  const [scores, setScores] = useState<Readonly<Record<string, string>>>(() =>
    Object.fromEntries(
      categories.map(({ key }) => [
        key,
        kept?.values["score." + key] ?? String(editor.sheet?.scores[key] ?? ""),
      ]),
    ),
  );
  /** The scores as of now. The form shows them only after its next render. */
  const scored = useRef(scores);
  const [isKept, setIsKept] = useState(kept !== undefined);
  const [hasProfile, setHasProfile] = useState(start.hasProfile);
  const element = useRef<HTMLFormElement | null>(null);
  const submission = useRef({
    id: kept?.submissionId ?? actionKey(),
    sent: kept?.sent,
  });
  const submitted = useRef("");
  const isLost = useRef(false);
  const release = useRef<(() => void) | undefined>(undefined);

  // A sheet on the device survives leaving the page. One that the browser could not store does not.
  useEffect(() => api.watchUnsaved(() => isLost.current), []);
  useEffect(() => () => release.current?.(), []);

  const status = useAction({
    api,
    revision,
    refresh,
    saved(reply: ActionReply) {
      return saved(reply);
    },
    acknowledged() {
      // The device has every edit, also when a lock took the page away in the meantime.
      const latest = readDraft(key);
      if (latest === undefined || JSON.stringify(latest.values) === submitted.current) {
        forget();
        return;
      }
      // Something was typed after it was sent. It opens again as a change to what was saved.
      submission.current = { id: actionKey(), sent: undefined };
      writeDraft(key, {
        at: latest.at,
        values: latest.values,
        submissionId: submission.current.id,
      });
    },
  });

  function forget() {
    removeDraft(name, editor.revision);
    isLost.current = false;
    setIsKept(false);
    release.current?.();
    release.current = undefined;
  }

  function typed(form: HTMLFormElement): Fields {
    const values: Fields = {};
    for (const [name, value] of new FormData(form))
      if (typeof value === "string") values[name] = value;
    // An empty box says so, or the saved profile would tick it again.
    for (const box of form.querySelectorAll<HTMLInputElement>('input[type="checkbox"]'))
      if (!box.checked) values[box.name] = "";
    for (const [category, value] of Object.entries(scored.current))
      values["score." + category] = value;
    return values;
  }

  function keep(values: Fields) {
    release.current ??= api.holdReload();
    isLost.current = !writeDraft(key, {
      at: Date.now(),
      values: { ...fields, ...values },
      submissionId: submission.current.id,
      ...(submission.current.sent === undefined ? {} : { sent: submission.current.sent }),
    });
    setIsKept(true);
  }

  function edited() {
    const values = typed(element.current!);
    keep(values);
    if (!("remember" in values)) return;
    const isRemembered = values.remember === "1";
    writeProfile(
      isRemembered
        ? Object.fromEntries(Object.entries(values).filter(([name]) => isProfile(name)))
        : null,
    );
    setHasProfile(isRemembered);
  }

  function submit(expectedRevision: number) {
    const form = element.current!;
    if (!form.reportValidity()) return;
    const values = { ...fields, ...typed(form) };
    // The same sheet sent again is one save. A changed one is another.
    const sent = sentAs(expectedRevision, values);
    if (submission.current.sent !== undefined && submission.current.sent !== sent)
      submission.current.id = actionKey();
    submission.current.sent = sent;
    submitted.current = JSON.stringify(values);
    keep(values);
    void status.submit(action, {
      ...values,
      submissionId: submission.current.id,
      expectedRevision: String(expectedRevision),
    });
  }

  function discard() {
    if (!window.confirm("Discard what you filled in on this sheet?")) return;
    forget();
    open();
  }

  return (
    <div
      ref={(node) => {
        element.current = node?.querySelector("form") ?? null;
      }}
    >
      {kept && (
        <p class="notice" role="status">
          What you filled in before is back. Submit it to save it.
        </p>
      )}
      <JudgingForm
        editor={start.editor}
        party={{}}
        path={action}
        control={{
          scores,
          score(category, value) {
            scored.current = { ...scored.current, [category]: value };
            setScores(scored.current);
            edited();
          },
          edited,
          submit: () => submit(editor.revision),
          pending: status.pending,
          profile: {
            isSaved: hasProfile,
            clear() {
              writeProfile(null);
              setHasProfile(false);
              const remember =
                element.current?.querySelector<HTMLInputElement>('[name="remember"]');
              if (remember) remember.checked = false;
            },
          },
          status: (
            <>
              {status.error && (
                <p class="error" role="alert">
                  {status.error}
                </p>
              )}
              {latest !== undefined && (
                <div class="warning" role="status">
                  <p>
                    Revision {latest} was saved elsewhere. This sheet is still the one before it.
                  </p>
                  <div class="cluster">
                    <button
                      type="button"
                      class={secondary}
                      onClick={() => {
                        forget();
                        open();
                      }}
                    >
                      Open revision {latest} instead
                    </button>
                    {isKept && (
                      <button
                        type="button"
                        class={secondary}
                        disabled={status.pending}
                        onClick={() => submit(latest)}
                      >
                        Save this one after it
                      </button>
                    )}
                  </div>
                </div>
              )}
              {isKept && (
                <div class="header-row">
                  <span class="muted">
                    {api.offline.value
                      ? "Connection lost. This sheet is kept on this device."
                      : "Not submitted yet. This sheet is kept on this device for 30 days."}
                  </span>
                  <button type="button" class={secondary} onClick={discard}>
                    Discard
                  </button>
                </div>
              )}
            </>
          ),
        }}
      />
    </div>
  );
}
