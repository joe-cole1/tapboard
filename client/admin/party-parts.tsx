import { useEffect, useId, useRef, useState } from "preact/hooks";
import type { GuestLink, PartyStatus, TastingSetting } from "../../src/shared/web/admin-parties.ts";
import { Choice } from "../shared/components/Choice.tsx";
import { Field, secondary, useAction, type FormBindings } from "./forms.tsx";
import { Copy, Section } from "./parts.tsx";
import { AdminRequestError } from "./session.ts";
import { EVENTS, useWhileShown } from "./view.tsx";

export const PARTIES = "/admin/tasting-parties";
export const api = (path: string) => path.replace("/admin", "/api/admin");

export const TASTINGS = [EVENTS, { label: "Tastings", href: "/admin/tastings" }];
export const JUDGING = [EVENTS, { label: "BJCP Judging", href: "/admin/judging" }];

/** A setting on a line of its own, with what it does. */
export function Setting({
  title,
  help,
  isOn,
  disabled = false,
  onChange,
}: {
  title: string;
  help: string;
  isOn: boolean;
  disabled?: boolean;
  onChange: (isOn: boolean) => void;
}) {
  const id = useId();
  return (
    <label class="setting-row">
      <span>
        <strong id={id}>{title}</strong>
        <small id={`${id}-help`}>{help}</small>
      </span>
      <input
        class="switch__control"
        type="checkbox"
        role="switch"
        checked={isOn}
        disabled={disabled}
        aria-labelledby={id}
        aria-describedby={`${id}-help`}
        onChange={(event) => onChange(event.currentTarget.checked)}
      />
    </label>
  );
}

/** Saves each setting as it changes. Until the page has read it again, it shows what was chosen. */
export function useSettings<Name extends TastingSetting>(
  saved: Readonly<Record<Name, boolean>>,
  { path, ...bindings }: Pick<FormBindings, "api" | "revision" | "refresh"> & { path: string },
) {
  const [wanted, setWanted] = useState<Partial<Record<Name, boolean>>>({});
  const status = useAction({ ...bindings, saved: () => bindings.refresh() });
  useEffect(() => {
    if (!status.pending) setWanted({});
  }, [saved]);
  useEffect(() => {
    if (status.error) setWanted({});
  }, [status.error]);
  return {
    error: status.error,
    isOn: (name: Name) => wanted[name] ?? saved[name],
    change(name: Name, isOn: boolean) {
      const next = { ...wanted, [name]: isOn };
      setWanted(next);
      // A change that waits behind another one carries both.
      const fields = Object.entries(next).map(([field, value]) => [field, value ? "1" : "0"]);
      void status.submit(
        `${api(path)}/actions/settings`,
        Object.fromEntries(fields) as Record<string, string>,
        true,
      );
    },
  };
}

/** Choices that each need a sentence. */
export function OptionCards<Value extends string>({
  label,
  name,
  value,
  options,
  onChange,
}: {
  label: string;
  name: string;
  value: Value;
  options: readonly { value: Value; title: string; help: string }[];
  onChange: (value: Value) => void;
}) {
  return (
    <fieldset class="option-cards">
      <legend class="sr-only">{label}</legend>
      {options.map((option) => (
        <label class="option-card" key={option.value}>
          <input
            type="radio"
            name={name}
            value={option.value}
            checked={option.value === value}
            onChange={() => onChange(option.value)}
          />
          <strong>{option.title}</strong>
          <span>{option.help}</span>
        </label>
      ))}
    </fieldset>
  );
}

export function Retention({ days }: { days: number | null }) {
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
export function ShareWithGuests({
  guest,
  intro,
}: {
  guest: GuestLink;
  intro?: string | undefined;
}) {
  return (
    <Section class="party-section" id="party-share-title" title="Invite guests" intro={intro}>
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

/** Follows whether the page fills the screen. */
export function useFullScreen(): boolean {
  const [isFull, setIsFull] = useState(document.fullscreenElement !== null);
  useEffect(() => {
    const change = () => setIsFull(document.fullscreenElement !== null);
    document.addEventListener("fullscreenchange", change);
    return () => document.removeEventListener("fullscreenchange", change);
  }, []);
  return isFull;
}

export function FullScreen({ isFull }: { isFull: boolean }) {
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
