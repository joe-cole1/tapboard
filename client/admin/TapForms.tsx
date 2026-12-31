import type { ComponentChildren, JSX } from "preact";
import { useEffect, useRef, useState } from "preact/hooks";
import type {
  ActionLink,
  TapBadge,
  TapConfiguration,
  TapFormUnits,
} from "../../src/shared/web/admin-taps.ts";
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

export function useTapAction({ api, saved, revision }: FormBindings) {
  const [pending, setPending] = useState(false);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const active = useRef<AbortController | undefined>(undefined);
  const retry = useRef<{ identity: string; key: string } | undefined>(undefined);
  const submitting = useRef<string | undefined>(undefined);
  const queued = useRef<Record<string, string> | undefined>(undefined);
  useEffect(() => () => active.current?.abort(), []);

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
    const controller = new AbortController();
    active.current = controller;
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
        const reply = await api.mutate<TapActionReply>(action, current, {
          key,
          signal: controller.signal,
        });
        retry.current = undefined;
        if (controller.signal.aborted) return;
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
        const next = queued.current;
        queued.current = undefined;
        if (next === undefined) {
          setNotice(reply.notice ?? "");
          setError(reply.error ?? "");
          await saved(reply);
          break;
        }
        current = next;
      }
    } catch (failure) {
      if (interrupted(failure) || controller.signal.aborted) return;
      if (
        failure instanceof AdminRequestError &&
        failure.status < 500 &&
        failure.error.code !== "idempotency.in_progress"
      )
        retry.current = undefined;
      setError(requestMessage(failure));
    } finally {
      active.current = undefined;
      submitting.current = undefined;
      queued.current = undefined;
      setPending(false);
    }
  }
  return { pending, notice, error, submit };
}

export function ActionForm({
  api,
  saved,
  revision,
  action,
  label,
  fields,
  children,
  submitClass = primary,
  autosave = false,
  disabled = false,
  formClass = "form",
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
  formClass?: string;
  after?: ComponentChildren;
  onSuccess?: () => void;
  tapNameForm?: boolean;
  confirm?: string | undefined;
}) {
  const status = useTapAction({
    api,
    revision,
    async saved(reply) {
      await saved(reply);
      onSuccess?.();
    },
  });
  const editingRevision = useRef<string | undefined>(undefined);
  function capture(form: HTMLFormElement): Record<string, string> {
    return {
      ...fields,
      ...(editingRevision.current === undefined ? {} : { updatedAt: editingRevision.current }),
      ...Object.fromEntries(
        Array.from(new FormData(form)).filter(
          (entry): entry is [string, string] => typeof entry[1] === "string",
        ),
      ),
    };
  }
  function save(form: HTMLFormElement) {
    if (disabled || !form.reportValidity() || (confirm !== undefined && !window.confirm(confirm)))
      return;
    const values = capture(form);
    editingRevision.current = undefined;
    void status.submit(action, values, autosave);
  }
  return (
    <form
      class={formClass}
      action={action}
      method="post"
      data-tap-name-form={tapNameForm || undefined}
      data-autosave-initialized={autosave ? "true" : undefined}
      onSubmit={(event) => {
        event.preventDefault();
        save(event.currentTarget);
      }}
      onInput={
        autosave
          ? () => {
              editingRevision.current ??= fields?.updatedAt;
            }
          : undefined
      }
      onChange={autosave ? (event) => save(event.currentTarget) : undefined}
    >
      {children}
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
            <option value="true" selected={enabled}>
              Shown
            </option>
            <option value="false" selected={!enabled}>
              Hidden
            </option>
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
