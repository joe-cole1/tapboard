import type { ComponentChildren, JSX } from "preact";
import { useEffect, useLayoutEffect, useRef, useState } from "preact/hooks";
import type {
  ActionLink,
  TapBadge,
  TapConfiguration,
  TapFormUnits,
} from "../../src/shared/web/admin-taps.ts";
import {
  fieldControls,
  fieldLabel,
  mergeField,
  readField,
  serverField,
  serverFieldText,
  submittedField,
  writeField,
  type FieldControl,
} from "./form-fields.ts";
import {
  actionKey,
  AdminRequestError,
  interrupted,
  requestMessage,
  type AdminClient,
} from "./session.ts";
import { tapLinkTarget } from "./tap-navigation.ts";

export interface TapActionReply {
  path: string;
  notice?: string;
  error?: string;
  revision?: string | number;
}

interface TapRevision {
  acknowledged: string;
  previous: Set<string>;
}

export interface FormBindings {
  revision: { current: TapRevision | undefined };
  api: AdminClient;
  saved: (reply: TapActionReply) => void | Promise<void>;
  /** Reads the page's data again. */
  refresh: () => void;
}

export const primary = "button button--primary button--touch";
export const secondary = "button button--secondary button--touch";

export function TapLink({
  href,
  children,
  class: className,
}: {
  href: string;
  children: ComponentChildren;
  class?: string;
}) {
  return (
    <a class={className} href={href} target={tapLinkTarget(href)}>
      {children}
    </a>
  );
}

export function TapBreadcrumb({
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
      <TapLink class="admin-breadcrumbs__back" href={parent.href}>
        <span class="sr-only">Back to </span>
        {parent.label}
      </TapLink>
      <ol class="admin-breadcrumbs__trail">
        {trail.map(({ label, href }) => (
          <li key={href}>
            <TapLink href={href}>{label}</TapLink>
          </li>
        ))}
        <li aria-current="page">{title}</li>
      </ol>
    </nav>
  );
}

export function Badge({ badge }: { badge: TapBadge }) {
  return <span class={`badge badge--${badge.tone}`}>{badge.label}</span>;
}

const STALE_CODES = new Set(["tap.stale_revision", "tap.changed", "display.settings_changed"]);

export function useTapAction({
  api,
  saved,
  revision,
  refresh,
  acknowledged,
  stale,
}: FormBindings & {
  /** One request was stored, even if a newer edit already waits behind it. */
  acknowledged?: (fields: Readonly<Record<string, string>>) => void;
  /** The request was based on an older Tap than the server's. */
  stale?: () => void;
}) {
  const [pending, setPending] = useState(false);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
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
    setPending(true);
    setError("");
    setNotice("");
    try {
      let current = fields;
      for (;;) {
        current = withAcknowledgedRevision(current);
        const request = identity(current);
        const key = retry.current?.identity === request ? retry.current.key : actionKey();
        submitting.current = request;
        retry.current = { identity: request, key };
        const reply = await api.mutate<TapActionReply>(action, current, { key });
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
            revision.current = { acknowledged, previous };
          }
        }
        acknowledged?.(current);
        const next = queued.current;
        queued.current = undefined;
        if (next === undefined) {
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
      setError(requestMessage(failure));
      if (failure instanceof AdminRequestError && STALE_CODES.has(failure.error.code)) {
        stale?.();
        refresh();
      }
    } finally {
      active.current = false;
      submitting.current = undefined;
      queued.current = undefined;
      setPending(false);
      release();
    }
  }
  return { pending, notice, error, submit, clearError: () => setError("") };
}

const isNumber = (target: EventTarget | null): target is HTMLInputElement =>
  target instanceof HTMLInputElement && target.type === "number";

export function ActionForm({
  api,
  saved,
  revision,
  refresh,
  action,
  label,
  fields,
  children,
  submitClass = primary,
  autosave = false,
  disabled = false,
  class: className = "form",
  after,
  onSuccess,
  tapNameForm,
  confirm,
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
  onSuccess?: () => void;
  tapNameForm?: boolean;
  confirm?: string | undefined;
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
  const [restored, setRestored] = useState(false);
  const basis = JSON.stringify([fields?.updatedAt, fields?.current]);

  const status = useTapAction({
    api,
    revision,
    refresh,
    async saved(reply) {
      await saved(reply);
      if (!autosave && element.current) startOver(element.current);
      onSuccess?.();
      if (element.current && !isEdited(element.current)) letGo();
    },
    acknowledged(submitted) {
      if (!element.current) return;
      for (const [name, control] of fieldControls(element.current))
        synced.current.set(name, submittedField(control, submitted));
    },
    stale() {
      if (autosave) refused.current = basis;
    },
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
    for (const [name, control] of fieldControls(form)) chosen.current.set(name, readField(control));
    if (isEdited(form)) release.current ??= api.holdReload();
    else letGo();
  }

  useLayoutEffect(() => {
    const form = element.current!;
    const key = [location.pathname + location.search, action, label, fields?.current].join("|");
    const controls = fieldControls(form);
    for (const [name, control] of controls) {
      rendered.current.set(name, serverField(control));
      synced.current.set(name, serverField(control));
    }
    const draft = api.takeDraft(key);
    if (draft) {
      const changed: string[] = [];
      for (const [name, { value, synced: before }] of draft) {
        const control = controls.get(name);
        if (!control) continue;
        if (mergeField(before, serverField(control), value).conflict) changed.push(name);
        write(name, control, value);
      }
      if (isEdited(form)) {
        release.current = api.holdReload();
        if (autosave) setConflicts(changed);
        setRestored(true);
        form.closest("details")?.setAttribute("open", "");
      }
    }
    return () => {
      if (api.state.peek() === "locked")
        api.keepDraft(
          key,
          new Map(
            edited(form).map(([name, control]) => [
              name,
              { value: readField(control), synced: synced.current.get(name) ?? "" },
            ]),
          ),
        );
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
    const changed: string[] = [];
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
    setConflicts([]);
    setRestored(false);
    void status.submit(action, capture(form), autosave);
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
      setRestored(false);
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
      data-tap-name-form={tapNameForm || undefined}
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
              if (isNumber(event.target) && event.target === document.activeElement) return;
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
      {children}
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
      {restored && (
        <p class="notice" role="status">
          What you typed before the lock is back. Save to keep it.
        </p>
      )}
      <div class="form-actions">
        <button class={submitClass} type="submit" disabled={disabled || status.pending}>
          {label}
        </button>
        {after}
      </div>
      {status.error && (
        <p class="error" role="alert">
          {status.error}
        </p>
      )}
      <output
        class="autosave-status"
        data-autosave-status
        data-autosave-state={
          status.pending ? "saving" : status.error ? "error" : status.notice ? "saved" : undefined
        }
        aria-live="polite"
      >
        {status.notice}
      </output>
    </form>
  );
}

export function Toggle({
  name,
  children,
  checked,
  required,
}: {
  name: string;
  children: ComponentChildren;
  checked?: boolean | undefined;
  required?: boolean | undefined;
}) {
  return (
    <label class="switch">
      <input
        class="switch__control"
        role="switch"
        type="checkbox"
        name={name}
        value="true"
        defaultChecked={checked}
        required={required}
      />
      {children}
    </label>
  );
}

/**
 * An option whose `selected` attribute stays the server's choice while the operator picks
 * another. A plain `selected` prop would move the operator's own pick instead.
 */
export function Choice({
  value,
  selected,
  children,
}: {
  value: string;
  selected: boolean;
  children: ComponentChildren;
}) {
  return (
    <option value={value} {...({ defaultSelected: selected } as object)}>
      {children}
    </option>
  );
}

export function TapSetupFields({
  units,
  configuration,
  number,
  enabled,
  isNew,
}: {
  units: TapFormUnits;
  configuration?: TapConfiguration;
  number: number;
  enabled: boolean;
  isNew?: boolean;
}) {
  const measure = (name: string, label: string, value?: string): JSX.Element => (
    <label class="field">
      {label}
      <input type="number" name={name} min="0" step="any" defaultValue={value ?? ""} />
    </label>
  );
  return (
    <>
      <input type="hidden" name="units" value={units.system} />
      <div class="auto-grid auto-grid--sm">
        <label class="field">
          Tap number{" "}
          <input
            name="tapNumber"
            type="number"
            min="1"
            max="1000000"
            defaultValue={number}
            required
          />
        </label>
        {isNew && (
          <label class="field">
            Name <input name="name" maxLength={120} placeholder="Optional" />
          </label>
        )}
        <label class="field">
          On the display
          <select name="enabled">
            <Choice value="true" selected={enabled}>
              Shown
            </Choice>
            <Choice value="false" selected={!enabled}>
              Hidden
            </Choice>
          </select>
        </label>
        <label class="field">
          Gas type{" "}
          <input name="gasType" maxLength={64} defaultValue={configuration?.gasType ?? ""} />
        </label>
        {measure(
          "servingPressureKpa",
          `Serving pressure (${units.pressure})`,
          configuration?.servingPressure,
        )}
        {measure("lineLengthMm", `Line length (${units.lineLength})`, configuration?.lineLength)}
        {measure(
          "lineDiameterMm",
          `Line diameter (${units.lineDiameter})`,
          configuration?.lineDiameter,
        )}
      </div>
      <label class="field">
        Notes{" "}
        <textarea
          name="notes"
          maxLength={2048}
          rows={4}
          defaultValue={configuration?.notes ?? ""}
        />
      </label>
    </>
  );
}
