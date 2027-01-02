import { cloneElement, createContext, type ComponentChildren, type VNode } from "preact";
import { useContext, useEffect, useId, useLayoutEffect, useRef, useState } from "preact/hooks";
import type { ActionLink, AdminBadge } from "../../src/shared/web/admin.ts";
import type { IssuedKey } from "../../src/shared/web/admin-connections.ts";
import { actionKey } from "../shared/action-key.ts";
import {
  fieldControls,
  fieldLabel,
  isSecret,
  mergeField,
  readField,
  serverField,
  serverFieldText,
  submittedField,
  writeField,
  type FieldControl,
} from "./form-fields.ts";
import { AdminRequestError, interrupted, requestMessage, type AdminClient } from "./session.ts";
import { linkTarget, withoutMessage } from "./navigation.ts";

export interface ActionReply {
  path: string;
  notice?: string;
  error?: string;
  revision?: string | number;
  /** A key that this request made. No later reply has it. */
  key?: IssuedKey;
}

interface Revision {
  acknowledged: string;
  previous: Set<string>;
}

export interface FormBindings {
  revision: { current: Revision | undefined };
  api: AdminClient;
  saved: (reply: ActionReply) => void | Promise<void>;
  /** Like `saved`, for a form that can leave the page with its save. The page says what it did. */
  done: (reply: ActionReply) => void;
  /** Reads the page's data again. */
  refresh: () => void;
  /** Waits until the page shows the data it last asked for. False if it could not be read. */
  drawn: () => Promise<boolean>;
}

export const primary = "button button--primary button--touch";
export const secondary = "button button--secondary button--touch";
export const danger = "button button--danger button--touch";

export function AdminLink({
  href,
  children,
  class: className,
  current,
}: {
  href: string;
  children: ComponentChildren;
  class?: string;
  /** Marks the page that is open, or the choice that is active. */
  current?: "page" | "true" | undefined;
}) {
  return (
    <a class={className} href={href} target={linkTarget(href)} aria-current={current}>
      {children}
    </a>
  );
}

export function Breadcrumb({
  parents = [],
  title,
}: {
  parents?: readonly ActionLink[];
  title: string;
}) {
  const trail = [{ label: "Admin", href: "/admin/overview" }, ...parents];
  const parent = trail.at(-1)!;
  return (
    <nav class="admin-breadcrumbs" aria-label="Breadcrumb">
      <AdminLink class="admin-breadcrumbs__back" href={parent.href}>
        <span class="sr-only">Back to </span>
        {parent.label}
      </AdminLink>
      <ol class="admin-breadcrumbs__trail">
        {trail.map(({ label, href }) => (
          <li key={href}>
            <AdminLink href={href}>{label}</AdminLink>
          </li>
        ))}
        <li aria-current="page">{title}</li>
      </ol>
    </nav>
  );
}

export function Badge({ badge }: { badge: AdminBadge }) {
  return <span class={badge.tone ? `badge badge--${badge.tone}` : "badge"}>{badge.label}</span>;
}

const UNDO_MS = 8_000;

/** What the server refused, by field name, for the fields inside a form. */
const FieldErrors = createContext<Readonly<Record<string, string>>>({});

/** The server names a grouped setting without its group: `detector.minMl` fails as `minMl`. */
function useFieldError(name: string | undefined): string | undefined {
  const errors = useContext(FieldErrors);
  return Object.entries(errors).find(
    ([field]) => name === field || name?.endsWith(`.${field}`),
  )?.[1];
}

export function useAction({
  api,
  saved,
  revision,
  refresh,
  acknowledged,
  stale,
  lost,
  settled,
  isSave = () => true,
}: Omit<FormBindings, "done" | "drawn"> & {
  /** One request was stored, even if a newer edit already waits behind it. */
  acknowledged?: (fields: Readonly<Record<string, string>>) => void;
  /** The request was based on an older record than the server's. */
  stale?: () => void;
  /** Someone else acted first, and the page may not keep what was refused. */
  lost?: ((message: string) => void) | undefined;
  /** Nothing is on its way anymore. */
  settled?: () => void;
  /** Whether leaving the page has to wait for the answer. */
  isSave?: () => boolean;
}) {
  const [pending, setPending] = useState(false);
  const [error, setError] = useState("");
  const [fieldErrors, setFieldErrors] = useState<Readonly<Record<string, string>>>({});
  const [notice, setNotice] = useState("");
  const [isConflict, setIsConflict] = useState(false);
  const active = useRef(false);
  const unmounted = useRef(false);
  const retry = useRef<{ identity: string; key: string } | undefined>(undefined);
  const submitting = useRef<string | undefined>(undefined);
  const queued = useRef<Record<string, string> | undefined>(undefined);
  // Leaving the page must not drop a save that is on its way, only its effect on the page.
  useEffect(
    () => () => {
      unmounted.current = true;
    },
    [],
  );

  function withAcknowledgedRevision(fields: Record<string, string>): Record<string, string> {
    const known = revision.current;
    return fields.updatedAt !== undefined && known?.previous.has(fields.updatedAt)
      ? { ...fields, updatedAt: known.acknowledged }
      : fields;
  }

  function clearError() {
    setError("");
    setFieldErrors({});
    setIsConflict(false);
  }

  async function submit(action: string, fields: Record<string, string>, coalesce = false) {
    const identity = (data: Record<string, string>) => JSON.stringify([action, data]);
    if (active.current) {
      if (coalesce) {
        queued.current =
          submitting.current === identity(withAcknowledgedRevision(fields)) ? undefined : fields;
      }
      return;
    }
    active.current = true;
    // A new build must not reload the page under a save, or under one that waits behind it.
    const release = api.holdReload();
    const answered = isSave() ? api.trackSave() : undefined;
    setPending(true);
    clearError();
    setNotice("");
    try {
      let current = fields;
      for (;;) {
        current = withAcknowledgedRevision(current);
        const request = identity(current);
        const key = retry.current?.identity === request ? retry.current.key : actionKey();
        submitting.current = request;
        retry.current = { identity: request, key };
        let reply: ActionReply;
        try {
          reply = await api.mutate<ActionReply>(action, current, { key });
        } catch (failure) {
          const isRefused = failure instanceof AdminRequestError && failure.status === 400;
          // A newer edit can hold what this one was refused for, such as a switch turned on next.
          if (!isRefused || queued.current === undefined) throw failure;
          current = queued.current;
          queued.current = undefined;
          continue;
        }
        retry.current = undefined;
        if (current.updatedAt !== undefined && reply.revision !== undefined) {
          const acknowledged = String(reply.revision);
          if (current.updatedAt !== acknowledged) {
            // Only chain revisions acknowledged in this view. A different base starts a new chain.
            const previous =
              revision.current?.acknowledged === current.updatedAt
                ? revision.current.previous
                : new Set<string>();
            previous.add(current.updatedAt);
            // Settings can return to what they were, and then their revision does too.
            previous.delete(acknowledged);
            revision.current = { acknowledged, previous };
          }
        }
        acknowledged?.(current);
        const next = queued.current;
        queued.current = undefined;
        if (next === undefined) {
          answered?.(reply.error === undefined);
          if (unmounted.current) return;
          setNotice(reply.notice ?? "");
          setError(reply.error ?? "");
          await saved(reply);
          break;
        }
        current = next;
      }
    } catch (failure) {
      if (interrupted(failure) || unmounted.current) return;
      if (
        failure instanceof AdminRequestError &&
        failure.status < 500 &&
        failure.error.code !== "idempotency.in_progress"
      )
        retry.current = undefined;
      if (lost && failure instanceof AdminRequestError && failure.status === 409) {
        lost(requestMessage(failure));
        return;
      }
      setError(requestMessage(failure));
      if (!(failure instanceof AdminRequestError)) return;
      setFieldErrors(failure.error.fields ?? {});
      setIsConflict(failure.status === 409);
      if (failure.status === 409 && failure.error.revision !== undefined) {
        stale?.();
        refresh();
      }
    } finally {
      active.current = false;
      submitting.current = undefined;
      queued.current = undefined;
      setPending(false);
      settled?.();
      answered?.(false);
      release();
    }
  }
  return { pending, notice, error, fieldErrors, isConflict, submit, clearError };
}

const isNumber = (target: EventTarget | null): target is HTMLInputElement =>
  target instanceof HTMLInputElement && target.type === "number";

export function ActionForm({
  api,
  saved,
  done,
  revision,
  refresh,
  drawn,
  action,
  label,
  fields,
  children,
  submitClass = primary,
  autosave = false,
  disabled = false,
  class: className = "form",
  after,
  acknowledge,
  confirm,
  conflictHelp,
  leaves = false,
}: FormBindings & {
  action: string;
  label: string;
  fields?: Record<string, string>;
  children?: ComponentChildren;
  submitClass?: string;
  autosave?: boolean;
  disabled?: boolean;
  class?: string;
  after?: ComponentChildren;
  /** A switch the operator turns on for one save only, such as accepting what it breaks. */
  acknowledge?: string;
  confirm?: string | undefined;
  /** What to do when the save lost to a newer record. */
  conflictHelp?: ComponentChildren;
  /**
   * The save can take this form off the page, so the page says what it did. `always`: so can a
   * refusal, because someone else acted first.
   */
  leaves?: boolean | "always";
}) {
  const element = useRef<HTMLFormElement>(null);
  /** The server's last rendered value of each field, and the value the form last agreed on. */
  const rendered = useRef(new Map<string, string>());
  const synced = useRef(new Map<string, string>());
  const attempted = useRef(new Map<string, string>());
  /** Each field as the operator last left it. A new view can move a select's choice by itself. */
  const chosen = useRef(new Map<string, string>());
  /** The view a refused save was based on. The save runs again once a newer one is merged. */
  const refused = useRef<string | undefined>(undefined);
  const release = useRef<(() => void) | undefined>(undefined);
  const [conflicts, setConflicts] = useState<readonly string[]>([]);
  /** What a lock did to the edits: they are back, without the secrets, or only secrets were typed. */
  const [restored, setRestored] = useState<"all" | "partly" | "nothing">();
  /** The units of the amounts in the form. */
  const units = useRef(fields?.units);
  const [isConverted, setIsConverted] = useState(false);
  const output = useRef<HTMLOutputElement>(null);
  const sending = useRef<Record<string, string> | undefined>(undefined);
  /** What the last save changed, with the values from before it. */
  const replaced = useRef(new Map<string, string>());
  const acknowledged = useRef(false);
  const undoTimer = useRef(0);
  const submitButton = useRef<HTMLButtonElement>(null);
  const [undo, setUndo] = useState<ReadonlyMap<string, string>>();
  const basis = JSON.stringify([fields?.updatedAt, fields?.current]);
  /** Another device can change the units or the keg while the form is open. */
  const draftName = useRef("");
  draftName.current = [action, label, fields?.current, fields?.units].join("|");

  const status = useAction({
    api,
    revision,
    refresh,
    isSave: () => element.current !== null && fieldControls(element.current).size > 0,
    async saved(reply) {
      await (leaves ? done : saved)(reply);
      // Until the page shows what was saved, starting over would bring the old values back. A
      // self-saving form can't wait, because its next edit would.
      const isShown = autosave || (await drawn());
      const form = element.current;
      if (!form) return;
      if (!autosave && isShown) startOver(form);
      const accepted = acknowledge === undefined ? undefined : fieldControls(form).get(acknowledge);
      if (accepted) writeField(accepted, "");
      if (isEdited(form)) return;
      letGo();
      if (replaced.current.size === 0) return;
      setUndo(replaced.current);
      undoTimer.current = window.setTimeout(dropUndo, UNDO_MS);
    },
    acknowledged(submitted) {
      if (!element.current) return;
      replaced.current = new Map();
      acknowledged.current = acknowledge !== undefined && submitted[acknowledge] === "true";
      for (const [name, control] of fieldControls(element.current)) {
        const value = submittedField(control, submitted);
        const before = synced.current.get(name) ?? "";
        if (autosave && name !== acknowledge && value !== before)
          replaced.current.set(name, before);
        synced.current.set(name, value);
      }
    },
    settled() {
      sending.current = undefined;
    },
    stale() {
      if (autosave) refused.current = basis;
    },
    lost:
      leaves === "always"
        ? (error) => done({ path: withoutMessage(location.href), error })
        : undefined,
  });

  function letGo() {
    release.current?.();
    release.current = undefined;
  }
  function edited(form: HTMLFormElement) {
    return Array.from(fieldControls(form)).filter(([name, control]) => {
      const value = readField(control);
      return value !== (synced.current.get(name) ?? "") && value !== serverField(control);
    });
  }
  function isEdited(form: HTMLFormElement) {
    return edited(form).length > 0;
  }
  /** An edit that a save already carries is not lost when the page is left. */
  function isUnsaved(form: HTMLFormElement) {
    const sent = sending.current;
    return edited(form).some(
      ([, control]) => sent === undefined || submittedField(control, sent) !== readField(control),
    );
  }
  function dropUndo() {
    window.clearTimeout(undoTimer.current);
    setUndo(undefined);
  }
  function undoSave(form: HTMLFormElement) {
    const controls = fieldControls(form);
    for (const [name, value] of undo ?? []) {
      const control = controls.get(name);
      if (control) write(name, control, value);
    }
    // What the operator accepted for the change also covers taking it back.
    const accepted = acknowledge === undefined ? undefined : controls.get(acknowledge);
    if (accepted && acknowledged.current) writeField(accepted, "true");
    output.current?.focus();
    save(form);
  }
  function write(name: string, control: FieldControl, value: string) {
    writeField(control, value);
    chosen.current.set(name, value);
    attempted.current.delete(name);
  }
  /** Clears a saved form, unless it was edited while the save ran. Then all of it stays. */
  function startOver(form: HTMLFormElement) {
    const controls = Array.from(fieldControls(form));
    if (controls.every(([name, control]) => readField(control) === synced.current.get(name))) {
      form.reset();
      chosen.current.clear();
    }
    for (const [name, control] of controls) synced.current.set(name, serverField(control));
  }
  function noteInput(form: HTMLFormElement) {
    dropUndo();
    setIsConverted(false);
    setRestored((known) => (known === "nothing" ? undefined : known));
    for (const [name, control] of fieldControls(form)) chosen.current.set(name, readField(control));
    if (isEdited(form)) release.current ??= api.holdReload();
    else letGo();
  }

  useLayoutEffect(() => {
    const form = element.current!;
    // A message leaves the address once it is read, so the address is only known when it's needed.
    const key = () => `${withoutMessage(location.href)}|${draftName.current}`;
    const controls = fieldControls(form);
    for (const [name, control] of controls) {
      rendered.current.set(name, serverField(control));
      synced.current.set(name, serverField(control));
    }
    const draft = api.takeDraft(key());
    if (draft) {
      const changed: string[] = [];
      for (const [name, { value, synced: before }] of draft.fields) {
        const control = controls.get(name);
        if (!control) continue;
        if (mergeField(before, serverField(control), value).conflict) changed.push(name);
        write(name, control, value);
      }
      // What the page shows beside the form can depend on it. One event for all of it, because a
      // field's own event can change the field next to it.
      form.dispatchEvent(new Event("input", { bubbles: true }));
      const isBack = isEdited(form);
      if (isBack) {
        release.current ??= api.holdReload();
        if (autosave) setConflicts(changed);
      }
      if (isBack || draft.isSecretDropped) {
        setRestored(!isBack ? "nothing" : draft.isSecretDropped ? "partly" : "all");
        form.closest("details")?.setAttribute("open", "");
      }
    }
    const forget = api.watchUnsaved(() => isUnsaved(form));
    return () => {
      forget();
      window.clearTimeout(undoTimer.current);
      if (api.state.peek() === "locked") {
        const typed = edited(form);
        const kept = typed.filter(([, control]) => !isSecret(control));
        api.keepDraft(
          key(),
          new Map(
            kept.map(([name, control]) => [
              name,
              { value: readField(control), synced: synced.current.get(name) ?? "" },
            ]),
          ),
          kept.length < typed.length,
        );
      }
      letGo();
    };
  }, []);

  // Runs after every render, because the page's data can change without this form's revision.
  useLayoutEffect(() => {
    const form = element.current!;
    // A view read before this page's own last save would undo that save.
    if (fields?.updatedAt !== undefined && revision.current?.previous.has(fields.updatedAt)) return;
    // The server trims and rounds, so this page's own save can come back in other words.
    const own =
      fields?.updatedAt !== undefined && fields.updatedAt === revision.current?.acknowledged;
    if (undo && fields?.updatedAt !== undefined && !own) dropUndo();
    const changed: string[] = [];
    // An amount typed in the old units would be saved as one in the new.
    const converts = units.current !== fields?.units;
    units.current = fields?.units;
    if (converts) {
      dropUndo();
      const amounts = edited(form).filter(([, control]) => isNumber(control));
      for (const [name, control] of amounts) {
        write(name, control, serverField(control));
        synced.current.set(name, serverField(control));
        rendered.current.set(name, serverField(control));
      }
      if (amounts.length > 0) {
        setIsConverted(true);
        setConflicts((known) =>
          known.filter((name) => !amounts.some(([amount]) => amount === name)),
        );
      }
    }
    for (const [name, control] of fieldControls(form)) {
      const server = serverField(control);
      if (server === rendered.current.get(name)) continue;
      const value = chosen.current.get(name) ?? readField(control);
      const field = mergeField(synced.current.get(name) ?? "", server, value);
      rendered.current.set(name, server);
      synced.current.set(name, server);
      if (field.value !== readField(control)) writeField(control, field.value);
      chosen.current.set(name, field.value);
      attempted.current.delete(name);
      if (autosave && field.conflict && !own) changed.push(name);
    }
    if (release.current && !isEdited(form)) letGo();
    if (changed.length > 0) setConflicts((known) => [...new Set([...known, ...changed])]);
    if (refused.current === undefined || refused.current === basis || status.pending) return;
    refused.current = undefined;
    // The save runs again, or the question about the changed fields takes the refusal's place.
    status.clearError();
    if (changed.length === 0 && conflicts.length === 0) save(form);
  });

  useEffect(() => {
    if (!autosave)
      element.current
        ?.querySelector<HTMLElement>('[aria-invalid="true"], [data-group-error]')
        ?.focus();
  }, [status.fieldErrors]);

  function capture(form: HTMLFormElement): Record<string, string> {
    return {
      ...fields,
      ...Object.fromEntries(
        Array.from(new FormData(form)).filter(
          (entry): entry is [string, string] => typeof entry[1] === "string",
        ),
      ),
    };
  }
  function save(form: HTMLFormElement) {
    for (const [name, control] of fieldControls(form))
      attempted.current.set(name, readField(control));
    if (disabled || !form.reportValidity() || (confirm !== undefined && !window.confirm(confirm)))
      return;
    // The button leaves with the reason for it, so the focus moves to what the save says.
    if (autosave && document.activeElement === submitButton.current) output.current?.focus();
    setConflicts([]);
    setRestored(undefined);
    dropUndo();
    sending.current = capture(form);
    void status.submit(action, sending.current, autosave);
  }
  function useSaved(form: HTMLFormElement) {
    const controls = fieldControls(form);
    for (const name of conflicts) {
      const control = controls.get(name);
      if (control) write(name, control, serverField(control));
    }
    setConflicts([]);
    // Autosave waited for this answer, so other fields may still hold an edit.
    if (isEdited(form)) save(form);
    else {
      setRestored(undefined);
      letGo();
    }
  }
  const controls = element.current && conflicts.length > 0 ? fieldControls(element.current) : null;
  return (
    <form
      ref={element}
      class={className}
      action={action}
      method="post"
      data-autosave-initialized={autosave ? "true" : undefined}
      onSubmit={(event) => {
        event.preventDefault();
        save(event.currentTarget);
      }}
      onInput={(event) => noteInput(event.currentTarget)}
      onChange={
        autosave
          ? (event) => {
              // Each arrow key or spinner step is a change, so a number saves when it loses focus.
              // Leaving a number that new units replaced counts as one too, though nobody typed it.
              if (
                isNumber(event.target) &&
                (isConverted || event.target === document.activeElement)
              )
                return;
              if (conflicts.length === 0) save(event.currentTarget);
            }
          : undefined
      }
      onFocusOut={
        autosave
          ? (event) => {
              const { target } = event;
              if (!isNumber(target) || conflicts.length > 0) return;
              const value = readField(target);
              if (value === attempted.current.get(target.name)) return;
              if (value !== synced.current.get(target.name) || !target.validity.valid)
                save(event.currentTarget);
            }
          : undefined
      }
    >
      <FieldErrors.Provider value={status.fieldErrors}>{children}</FieldErrors.Provider>
      {controls && (
        <div class="notice" role="alert">
          {conflicts.map((name) => {
            const control = controls.get(name);
            if (!control) return null;
            const text = serverFieldText(control);
            return (
              <p key={name}>
                {fieldLabel(control)} changed on another device{" "}
                {text === "" ? "and is now empty" : `to “${text}”`}.
              </p>
            );
          })}
          <p>Save to replace it with what you typed, or keep the other change.</p>
          <button
            class={secondary}
            type="button"
            onClick={() => element.current && useSaved(element.current)}
          >
            Keep the other change
          </button>
        </div>
      )}
      {isConverted && (
        <p class="notice" role="status">
          The units changed on another device, so the amounts show what is saved. Type yours again.
        </p>
      )}
      {restored && (
        <p class="notice" role="status">
          {restored === "nothing"
            ? "The lock removed the password, key or PIN you typed. Type it again."
            : `What you typed before the lock is back${restored === "partly" ? ", except passwords and keys" : ""}. Save to keep it.`}
        </p>
      )}
      <div class="form-actions">
        <button
          ref={submitButton}
          class={submitClass}
          type="submit"
          disabled={disabled || status.pending}
          // Autosave needs its button only when a save waits for the operator.
          hidden={autosave && !status.error && !restored && conflicts.length === 0}
        >
          {label}
        </button>
        {after}
        <output
          ref={output}
          class="autosave-status"
          data-autosave-status
          data-autosave-state={
            status.pending ? "saving" : status.error ? "error" : status.notice ? "saved" : undefined
          }
          aria-live="polite"
          tabIndex={-1}
        >
          {autosave && status.pending ? "Saving…" : !leaves && status.notice}
        </output>
        {undo && (
          <button
            class={secondary}
            type="button"
            onClick={() => element.current && undoSave(element.current)}
          >
            Undo
          </button>
        )}
      </div>
      {status.error && (
        <p class="error" role="alert">
          {status.error}
        </p>
      )}
      {status.isConflict && conflictHelp}
    </form>
  );
}

function FieldError({ id, children }: { id: string; children: ComponentChildren }) {
  return (
    <small class="field__error" id={id}>
      {children}
    </small>
  );
}

/** What the server refused about a group of controls, such as the words of a tasting. */
export function GroupError({ name, id }: { name: string; id?: string }) {
  const error = useFieldError(name);
  return error ? (
    <p class="field__error" id={id} tabIndex={-1} data-group-error>
      {error}
    </p>
  ) : null;
}

/** One labelled control, with its help and what the server refused about it. */
export function Field({
  label,
  help,
  children: control,
}: {
  label: ComponentChildren;
  help?: ComponentChildren;
  children: VNode<{ name?: string }>;
}) {
  const id = useId();
  const error = useFieldError(control.props.name);
  const described = [help && `${id}-help`, error && `${id}-error`].filter(Boolean).join(" ");
  return (
    <div class="field">
      <label for={id}>{label}</label>
      {cloneElement<object>(control, {
        id,
        "aria-describedby": described || undefined,
        "aria-invalid": error ? "true" : undefined,
      })}
      {help && (
        <small class="field__help" id={`${id}-help`}>
          {help}
        </small>
      )}
      {error && <FieldError id={`${id}-error`}>{error}</FieldError>}
    </div>
  );
}

export function Toggle({
  name,
  value = "true",
  children,
  checked,
  required,
  disabled,
}: {
  name: string;
  /** What is sent while it is on. */
  value?: string;
  children: ComponentChildren;
  checked?: boolean | undefined;
  required?: boolean | undefined;
  disabled?: boolean | undefined;
}) {
  const error = useFieldError(name);
  const id = useId();
  const field = (
    <label class="switch">
      <input
        class="switch__control"
        role="switch"
        type="checkbox"
        name={name}
        value={value}
        defaultChecked={checked}
        required={required}
        disabled={disabled}
        aria-invalid={error ? "true" : undefined}
        aria-describedby={error ? id : undefined}
      />
      <span>{children}</span>
    </label>
  );
  return error ? (
    <div>
      {field}
      <FieldError id={id}>{error}</FieldError>
    </div>
  ) : (
    field
  );
}
