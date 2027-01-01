import { useEffect, useRef } from "preact/hooks";
import type { IssuedKey } from "../../src/shared/web/admin-connections.ts";
import { AdminLink, secondary } from "./forms.tsx";
import { Copy, Section } from "./parts.tsx";
import type { AdminClient } from "./session.ts";

const Example = ({ children }: { children: string }) => (
  <pre tabIndex={0} role="group" aria-label="Example">
    <code>{children}</code>
  </pre>
);

/** `date` runs on the operator's own computer, so the example is always about now. */
const reading = [
  '"{\\"client_sample_id\\":\\"curl-$(date -u +%s)\\"',
  '\\"measured_at\\":\\"$(date -u +%Y-%m-%dT%H:%M:%SZ)\\"',
  '\\"readings\\":[{\\"metric\\":\\"temperature\\",\\"value\\":4,\\"unit\\":\\"c\\"}]}"',
].join(",");

function curl({ endpointUrl, key, isInAddress }: IssuedKey, data: string): string {
  return [
    `curl --fail-with-body --request POST "${endpointUrl}"`,
    ...(isInAddress ? [] : [`--header "Authorization: Bearer ${key}"`]),
    '--header "Content-Type: application/json"',
    `--data ${data}`,
  ].join(" \\\n  ");
}

const esphome = ({ endpointUrl, key, isInAddress }: IssuedKey): string => `http_request:

interval:
  - interval: 10s
    then:
      - http_request.post:
          url: "${endpointUrl}"
          request_headers:
${isInAddress ? "" : `            Authorization: "Bearer ${key}"\n`}            Content-Type: application/json
          json: |-
            root["weight"] = id(keg_weight).state;`;

function Use({ issued }: { issued: IssuedKey }) {
  const { endpointUrl, key } = issued;
  switch (issued.kind) {
    case "json-webhook":
      return (
        <>
          <h3>Send a message</h3>
          <p>
            Send the device's own JSON here
            {issued.isInAddress && ". The key is part of the address"}:
          </p>
          <p>
            <code>POST {endpointUrl}</code>
          </p>
          <p>To try it from a computer:</p>
          <Example>{curl(issued, `'{"weight": 12.4, "temp": 4.1}'`)}</Example>
          <p>
            From ESPHome, with a sensor whose ID is <code>keg_weight</code>:
          </p>
          <Example>{esphome(issued)}</Example>
          <p>Tapboard then shows the message's fields, and you choose what each one means.</p>
        </>
      );
    case "maintenance-key":
      return (
        <>
          <h3>Log a cleaning</h3>
          <p>
            <code>POST {endpointUrl}</code>
          </p>
          <p>To try it from a computer, which logs a cleaning for every Tap's line:</p>
          <Example>{curl(issued, `'{"type":"line_cleaned","tap":"all"}'`)}</Example>
          <p>
            Use a Tap's number instead of <code>"all"</code> for one line, or{" "}
            <code>{'{"type":"keg_cleaned","keg":3}'}</code> for a keg.
          </p>
        </>
      );
    case "read-key":
      return (
        <>
          <h3>Ask for the current state</h3>
          <p>
            <code>GET {endpointUrl}</code>
          </p>
          <p>To try it from a computer:</p>
          <Example>
            {`curl --fail-with-body "${endpointUrl}" \\\n  --header "Authorization: Bearer ${key}"`}
          </Example>
          <p>
            The answer is JSON with one state for each Tap and piece of Equipment this key may read.
          </p>
        </>
      );
    case "scale":
      return (
        <>
          <h3>Send Tap 1 measurements</h3>
          <p>Endpoint</p>
          <p>
            <code>{endpointUrl}</code>
          </p>
          <p>
            First choose it as Tap 1's temperature and pressure source on that Tap's Sensors page.
            For another Tap, change the number at the end of the endpoint.
          </p>
          <p>
            The example sends one test temperature of 4 °C, which the Tap shows until its next
            reading. It never changes the keg level.
          </p>
          <Example>{curl(issued, reading)}</Example>
        </>
      );
  }
}

/**
 * A key that was just made. It is only in this page's memory: leaving, loading the page again or a
 * lock drops it, and the server can't send it again.
 */
export function OneTimeKey({
  api,
  issued,
  close,
}: {
  api: AdminClient;
  issued: IssuedKey;
  /** Shows the connection again, for a key that was replaced on the connection's own page. */
  close?: () => void;
}) {
  const heading = useRef<HTMLHeadingElement>(null);
  // A new build must not reload the page before the key was copied.
  useEffect(() => api.holdReload(), [api]);
  useEffect(() => heading.current?.focus(), []);
  const isProgram = issued.kind === "read-key" || issued.kind === "maintenance-key";
  return (
    <>
      <header class="page-header">
        <h1 ref={heading} tabIndex={-1}>
          {issued.title}
        </h1>
        <p>
          This key is shown only once. Copy it to the {isProgram ? "program or device" : "device"}{" "}
          before you leave this page.
        </p>
      </header>
      <Section id="key-heading" title={issued.name} class="card one-time-secret">
        <p class="warning">
          <strong>Keep this key safe.</strong> Tapboard can't show it again.
        </p>
        <p id="machine-key-label">Key</p>
        <output id="machine-key" class="one-time-secret__value" aria-labelledby="machine-key-label">
          {issued.key}
        </output>
        <div class="cluster">
          <Copy value={issued.key} label="Copy key" text="Copy key" />
        </div>
        <Use issued={issued} />
        <p>To replace this key later, open {issued.name} under Connections.</p>
        <p>
          {close ? (
            <button class={secondary} type="button" onClick={close}>
              Open {issued.name}
            </button>
          ) : (
            <AdminLink class={secondary} href={issued.href}>
              Open {issued.name}
            </AdminLink>
          )}
        </p>
      </Section>
    </>
  );
}
