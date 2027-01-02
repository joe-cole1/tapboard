import type { ComponentChildren } from "preact";
import { useLayoutEffect, useRef, useState } from "preact/hooks";
import type {
  DestinationView,
  PollIntervalOption,
  PollingView,
  ReadKeyFields,
  TargetChoice,
  Tick,
} from "../../src/shared/web/admin-connections.ts";
import { Choice } from "../shared/components/Choice.tsx";
import { arrangeRows } from "./form-fields.ts";
import { Field, secondary, Toggle } from "./forms.tsx";
import type { AdminClient } from "./session.ts";
import { HARDWARE } from "./view.tsx";

export const CONNECTIONS = { label: "Connections", href: "/admin/connections" };
export const PARENTS = [HARDWARE, CONNECTIONS];

/** The rows a form had when the page locked, so what was typed in them comes back to its place. */
const openRows = new Map<
  string,
  { count: number; places: readonly unknown[]; names: readonly string[] }
>();

/**
 * The rows a form shows: the saved ones, each where it was first shown, and those the operator
 * adds. Returns the saved row of each place, which an added one doesn't have, and what sets the
 * number of places.
 */
export function useRows<Row>(
  api: AdminClient,
  name: string,
  saved: readonly Row[],
  {
    max,
    spare = 0,
    area,
    control,
    ...match
  }: {
    max: number;
    /** Empty places to show after the saved rows. */
    spare?: number;
    area: { readonly current: HTMLElement | null };
    /** The name of the control that names a place's row. */
    control: (place: number) => string;
    same: readonly ((row: Row, before: Row) => boolean)[];
    nameOf: (row: Row) => string;
  },
): [readonly (Row | undefined)[], (count: number) => void] {
  const key = `${location.pathname}|${name}`;
  const [kept] = useState(() => openRows.get(key));
  const [count, setCount] = useState(kept?.count ?? 0);
  const places = useRef((kept?.places ?? []) as readonly (Row | undefined)[]);
  const typedIn = (element: HTMLElement | null, place: number) =>
    element?.querySelector<HTMLInputElement>(`[name="${control(place)}"]`)?.value ?? "";
  places.current = arrangeRows(places.current, saved, {
    ...match,
    max,
    typed: (place) => (area.current ? typedIn(area.current, place) : (kept?.names[place] ?? "")),
  });
  const shown = Math.min(max, Math.max(count, places.current.length + spare));
  const latest = useRef({ count, shown });
  latest.current = { count, shown };
  useLayoutEffect(() => {
    const element = area.current;
    openRows.delete(key);
    return () => {
      if (api.state.peek() === "locked")
        openRows.set(key, {
          count: latest.current.count,
          places: places.current,
          names: Array.from({ length: latest.current.shown }, (_, place) =>
            typedIn(element, place),
          ),
        });
    };
  }, [key]);
  return [Array.from({ length: shown }, (_, place) => places.current[place]), setCount];
}

export function NameField({ name = "name", value }: { name?: string; value?: string }) {
  return (
    <Field label="Name">
      <input name={name} maxLength={120} required autoComplete="off" defaultValue={value} />
    </Field>
  );
}

function RadioChoice({
  name,
  value,
  checked,
  children,
}: {
  name: string;
  value: string;
  checked: boolean;
  children: ComponentChildren;
}) {
  return (
    <label class="choice">
      <input type="radio" name={name} value={value} defaultChecked={checked} />
      <span>{children}</span>
    </label>
  );
}

const Ticks = ({ boxes }: { boxes: readonly Tick[] }) => (
  <>
    {boxes.map(({ name, label, checked }) => (
      <label class="choice" key={name}>
        <input type="checkbox" name={name} value="true" defaultChecked={checked} />
        <span>{label}</span>
      </label>
    ))}
  </>
);

/** All of a kind, or only the ticked ones. */
export function TargetFields({
  name,
  targets,
}: {
  name: "taps" | "equipment";
  targets: TargetChoice;
}) {
  const isTaps = name === "taps";
  return (
    <fieldset class="fieldset choice-group">
      <legend>{isTaps ? "Taps" : "Equipment"}</legend>
      <RadioChoice name={name} value="all" checked={!targets.isChosen}>
        {isTaps ? "All Taps, also new ones" : "All Equipment, also new"}
      </RadioChoice>
      <RadioChoice name={name} value="chosen" checked={targets.isChosen}>
        {isTaps ? "Only these Taps" : "Only this Equipment"}
      </RadioChoice>
      <div class="choice-group__list">
        {targets.boxes.length === 0 && (
          <p class="muted">{isTaps ? "There are no Taps yet." : "There is no Equipment yet."}</p>
        )}
        <Ticks boxes={targets.boxes} />
      </div>
    </fieldset>
  );
}

export function EquipmentTicks({ intro, boxes }: { intro: string; boxes: readonly Tick[] }) {
  return (
    <fieldset class="fieldset">
      <legend>Equipment</legend>
      <p class="muted">{intro}</p>
      {boxes.length === 0 && <p class="muted">There is no Equipment yet.</p>}
      <Ticks boxes={boxes} />
    </fieldset>
  );
}

export function ReadScope({ fields }: { fields: ReadKeyFields }) {
  return (
    <>
      <NameField value={fields.name} />
      <TargetFields name="taps" targets={fields.taps} />
      <EquipmentTicks
        intro="Choose what else it may read. Equipment never shows on public pages."
        boxes={fields.equipment}
      />
      <Toggle name="showMysteryNames" checked={fields.showMysteryNames}>
        Show Mystery Taps' real names{" "}
        <small>Anyone with this key can then learn what a Mystery Tap is.</small>
      </Toggle>
    </>
  );
}

/** Where a JSON webhook's device puts its key. */
export function KeyPlace({ isInAddress }: { isInAddress: boolean }) {
  return (
    <fieldset class="fieldset">
      <legend>Where the device puts the key</legend>
      <RadioChoice name="keyPlace" value="header" checked={!isInAddress}>
        In a header (recommended)
      </RadioChoice>
      <RadioChoice name="keyPlace" value="address" checked={isInAddress}>
        In the address{" "}
        <small>
          Only for devices that can't send headers. The key can show up in the logs of a proxy in
          front of Tapboard.
        </small>
      </RadioChoice>
    </fieldset>
  );
}

export function PrivateNetwork({
  checked,
  use = "For receivers on your own network or VPN, such as n8n or Node-RED over Tailscale.",
}: {
  checked: boolean;
  use?: string | undefined;
}) {
  return (
    <>
      <Toggle name="allowPrivateNetwork" checked={checked}>
        Allow private network address
      </Toggle>
      <p class="muted">
        {use} Allows 10.0.0.0/8, 172.16.0.0/12, 192.168.0.0/16, 100.64.0.0/10 and fc00::/7, which
        includes the Docker network. The Tapboard server's own addresses, link-local addresses and
        multicast stay blocked.
      </p>
    </>
  );
}

export const BROKER_NETWORK = "Needed for a broker on your home network or VPN.";

export function BrokerFields({ broker }: { broker: DestinationView["broker"] }) {
  const isSaved = broker?.isPasswordSaved === true;
  return (
    <>
      <Field label="Address">
        <input
          name="url"
          type="url"
          maxLength={2048}
          defaultValue={broker?.url}
          placeholder="mqtt://192.168.1.20:1883"
          required
          autoComplete="off"
        />
      </Field>
      <p class="muted">
        Starts with <code>mqtts://</code>, or <code>mqtt://</code> for a broker without encryption.
        With <code>mqtt://</code>, the password and every message can be read by others on the
        network between Tapboard and the broker.
      </p>
      <div class="auto-grid auto-grid--md">
        <Field label="User name (optional)">
          <input
            name="username"
            maxLength={256}
            defaultValue={broker?.username}
            autoComplete="off"
            autoCapitalize="none"
            spellcheck={false}
          />
        </Field>
        <Field label="Password">
          <input
            name="password"
            type="password"
            maxLength={4096}
            placeholder={isSaved ? "Saved" : undefined}
            autoComplete="new-password"
          />
        </Field>
      </div>
      <p class="muted">
        Tapboard never shows the password again.
        {isSaved &&
          " Leave it empty to keep it. An address with another scheme, host or port discards it."}
      </p>
    </>
  );
}

export function PollingFields({
  polling,
  intervals,
}: {
  polling: PollingView | null;
  intervals: readonly PollIntervalOption[];
}) {
  const isSaved = polling?.isHeaderSaved === true;
  return (
    <>
      <Field label="Address">
        <input
          name="url"
          type="url"
          maxLength={2048}
          defaultValue={polling?.url}
          placeholder="http://192.168.1.50/status"
          required
          autoComplete="off"
        />
      </Field>
      <p class="muted">
        Tapboard shows this address in Admin, so put a password or key in the header below, not
        here. Use the device's IP address if its name ends in <code>.local</code>.
      </p>
      <Field label="Read every">
        <select name="interval">
          {intervals.map(({ value, label }) => (
            <Choice
              key={value}
              value={String(value)}
              selected={value === (polling?.intervalSeconds ?? 10)}
            >
              {label}
            </Choice>
          ))}
        </select>
      </Field>
      <p class="muted">
        Use 10 seconds or less for a flow meter, so each pour is counted on its own.
      </p>
      <PrivateNetwork
        checked={polling?.allowPrivateNetwork === true}
        use="Needed for a device on your home network or VPN."
      />
      <div class="auto-grid auto-grid--md">
        <Field label="Secret header name (optional)">
          <input
            name="headerName"
            maxLength={128}
            defaultValue={polling?.headerName}
            placeholder="Authorization"
            autoComplete="off"
            spellcheck={false}
          />
        </Field>
        <Field label="Secret header value">
          <input
            name="headerValue"
            type="password"
            maxLength={2048}
            placeholder={isSaved ? "Saved" : undefined}
            autoComplete="new-password"
          />
        </Field>
      </div>
      <p class="muted">
        Tapboard never shows the value again.
        {isSaved && " Leave it empty to keep it. An address with another host or port discards it."}
      </p>
    </>
  );
}

const EVENT_GROUPS = [
  ["Serving", 0, 3],
  ["Alerts", 3, 6],
  ["System", 6, undefined],
] as const;

export function EventFields({ events }: { events: readonly Tick[] }) {
  return (
    <fieldset class="fieldset">
      <legend>Events</legend>
      <div class="outbound-subscription-groups">
        {EVENT_GROUPS.map(([title, from, to]) => (
          <div key={title} role="group" aria-label={title}>
            <p class="outbound-subscription-group__title">{title}</p>
            <div class="auto-grid auto-grid--md">
              {events.slice(from, to).map(({ name, label, checked }) => (
                <Toggle key={name} name={name} checked={checked}>
                  {label}
                </Toggle>
              ))}
            </div>
          </div>
        ))}
      </div>
    </fieldset>
  );
}

const METHODS = ["POST", "PUT", "PATCH"];

export function MethodField({ value }: { value: string }) {
  return (
    <Field label="HTTP method">
      <select name="webhookMethod">
        {METHODS.map((method) => (
          <Choice key={method} value={method} selected={method === value}>
            {method}
          </Choice>
        ))}
      </select>
    </Field>
  );
}

/** The headers sent with every request. A secret value is never shown, so its field stays empty. */
export function HeaderFields({
  api,
  staticHeaders,
  secretHeaders,
  max,
}: Pick<DestinationView, "staticHeaders" | "secretHeaders"> & { api: AdminClient; max: number }) {
  const area = useRef<HTMLDivElement>(null);
  const rows = { max, area, nameOf: ({ name }: { name: string }) => name };
  const [statics, setStatics] = useRows(api, "static", staticHeaders, {
    ...rows,
    control: (place) => `static_header_${place}_name`,
    same: [(row, before) => row.name === before.name],
  });
  const [secrets, setSecrets] = useRows(api, "secret", secretHeaders, {
    ...rows,
    control: (place) => `secret_header_${place}_name`,
    same: [(row, before) => row.slot === before.slot],
  });
  return (
    <div ref={area} class="stack">
      <fieldset class="fieldset">
        <legend>Headers</legend>
        <p class="muted">
          These values are shown here and sent with every request. Put passwords and keys under
          Secret headers. To remove a header, clear its name and value.
        </p>
        {statics.map((header, index) => (
          <div class="outbound-header-row" key={index}>
            <Field label="Header name">
              <input
                name={`static_header_${index}_name`}
                maxLength={64}
                defaultValue={header?.name}
                autoComplete="off"
              />
            </Field>
            <Field label="Header value">
              <input
                name={`static_header_${index}_value`}
                maxLength={1024}
                defaultValue={header?.value}
                autoComplete="off"
              />
            </Field>
          </div>
        ))}
        {statics.length < max && (
          <button class={secondary} type="button" onClick={() => setStatics(statics.length + 1)}>
            Add header
          </button>
        )}
      </fieldset>
      <fieldset class="fieldset">
        <legend>Secret headers</legend>
        <p class="muted">
          These values are never shown again. Leave a value blank to keep the saved one. To remove a
          header, clear its name.
        </p>
        {secrets.map((header, index) => {
          return (
            <div class="outbound-header-row" key={index}>
              <Field label="Header name">
                <input
                  name={`secret_header_${index}_name`}
                  maxLength={64}
                  defaultValue={header?.name}
                  autoComplete="off"
                />
              </Field>
              {header && (
                <input type="hidden" name={`secret_header_${index}_slot`} value={header.slot} />
              )}
              <Field label={header ? "New value" : "Secret value"}>
                <input
                  name={`secret_header_${index}_value`}
                  type="password"
                  maxLength={1024}
                  autoComplete="new-password"
                />
              </Field>
            </div>
          );
        })}
        {secrets.length < max && (
          <button class={secondary} type="button" onClick={() => setSecrets(secrets.length + 1)}>
            Add secret header
          </button>
        )}
      </fieldset>
    </div>
  );
}

export function NoSecretStorage() {
  return (
    <p class="warning" role="alert">
      Tapboard can't store or read keys. Set a valid TAPBOARD_SECRET_KEY on the server before you
      save an API key. This server key is not your Brewfather API key. If a key was saved here
      before, restore the server key it was saved with, or follow the documented key rotation.
    </p>
  );
}

/** The User ID and API key belong to one account, so they are entered together. */
export function BrewfatherFields({ keyLabel }: { keyLabel: string }) {
  return (
    <>
      <Field label="User ID">
        <input name="userId" autoComplete="off" maxLength={120} required />
      </Field>
      <Field label={keyLabel}>
        <input name="apiKey" type="password" autoComplete="new-password" maxLength={256} />
      </Field>
    </>
  );
}
