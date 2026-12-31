import { useEffect, useState } from "preact/hooks";
import type { ScaleReadout, TapScaleView } from "../../src/shared/web/admin-taps.ts";
import {
  ActionForm,
  Badge,
  secondary,
  Breadcrumb,
  Field,
  AdminLink,
  Toggle,
  type FormBindings,
} from "./forms.tsx";

const RECONNECT_MS = 1_500;
/** The server sends a reading every second, so a quiet stream is a lost one. */
const SILENCE_MS = 10_000;

export function TapScale({
  view,
  action,
  ...bindings
}: FormBindings & {
  view: TapScaleView;
  action: string;
}) {
  const { api, refresh } = bindings;
  const { tap, scale, step, result } = view;
  const [tick, setTick] = useState<{ key: string; reading: ScaleReadout | null }>();
  const [lost, setLost] = useState(false);
  const [connection, setConnection] = useState(0);
  const workspace = api.workspace.value;
  const live = scale !== null && (step === "empty" || step === "known" || step === "verify");
  const source = scale?.sourceId;
  const key = scale?.key;
  const known = step === "verify" ? view.knownG : null;
  const reading = tick && tick.key === key ? tick.reading : view.reading;

  useEffect(() => (tap.paused ? api.holdReload() : undefined), [api, tap.paused]);

  useEffect(() => {
    if (!live || !source || !key) return;
    const query = new URLSearchParams({ tap: tap.id, source, on: key, workspace });
    if (known !== null) query.set("known", String(known));
    const stream = new EventSource("/api/admin/scales/events?" + query.toString());
    let timer = 0;
    let closed = false;
    const close = () => {
      closed = true;
      window.clearTimeout(timer);
      stream.close();
    };
    // A refused or silent stream never comes back by itself, so open another one.
    const reconnect = () => {
      if (closed) return;
      window.clearTimeout(timer);
      stream.close();
      setLost(true);
      void api
        .validateStreamSession()
        .catch(() => undefined)
        .finally(() => {
          if (!closed)
            timer = window.setTimeout(() => setConnection((count) => count + 1), RECONNECT_MS);
        });
    };
    const heard = () => {
      window.clearTimeout(timer);
      timer = window.setTimeout(reconnect, SILENCE_MS);
    };
    heard();
    const resume = (event: PageTransitionEvent) => {
      if (event.persisted) refresh();
    };
    stream.addEventListener("scale.reading", (event: MessageEvent<string>) => {
      if (closed) return;
      heard();
      const value = JSON.parse(event.data) as { reading: ScaleReadout | null };
      setTick({ key, reading: value.reading });
      setLost(false);
      if (value.reading === null) {
        close();
        refresh();
      }
    });
    stream.addEventListener("error", reconnect);
    window.addEventListener("pagehide", close);
    window.addEventListener("pageshow", resume);
    return () => {
      close();
      window.removeEventListener("pagehide", close);
      window.removeEventListener("pageshow", resume);
    };
  }, [api, live, source, key, workspace, tap.id, known, connection]);

  const fields = { source: source ?? "", on: key ?? "" };
  const currentReading = lost ? null : reading;
  const readout = (
    <div id="scale-reading" data-live-reading>
      <p class="scale-reading__weight">{currentReading?.weight ?? "—"}</p>
      <p class="status-line">
        <span role="status">
          <Badge
            badge={
              currentReading
                ? { label: currentReading.state, tone: currentReading.tone }
                : { label: lost ? "Reconnecting to the scale…" : "No reading", tone: "warning" }
            }
          />
        </span>
        {currentReading?.detail && <span>{currentReading.detail}</span>}
      </p>
    </div>
  );

  return (
    <>
      <Breadcrumb
        title="Check the scale"
        parents={[{ label: "Taps", href: "/admin/taps" }, ...view.breadcrumbParents]}
      />
      <h1 data-tap-view>Check the scale</h1>
      <p>
        Tap {tap.number}
        {scale && ` · ${scale.name}`}. You need something whose weight you know, ideally 10 lb (5
        kg) or more.
      </p>
      {(view.choices.length > 1 || (scale === null && view.choices.length > 0)) && (
        <nav class="cluster" aria-label="Choose a scale">
          {view.choices.map((choice) => (
            <a
              class={secondary}
              key={choice.id}
              href={choice.href}
              aria-current={choice.id === source ? "true" : undefined}
            >
              {choice.label}
            </a>
          ))}
        </nav>
      )}
      {tap.paused && (
        <p class="warning">
          The keg level is paused until you press Done. Guests see the last level and “Needs
          attention”. Beer poured now is counted only if this Tap has a flow meter.
        </p>
      )}
      {view.interrupted && (
        <p class="warning" role="status">
          This scale check changed. Read the empty scale again to continue.
        </p>
      )}
      {step === "none" && (
        <section class="empty-state">
          <h2>No scale to check</h2>
          <p>This Tap has no selected scale that sends its whole weight.</p>
          <AdminLink class={secondary} href={tap.href}>
            Back to the sensors
          </AdminLink>
        </section>
      )}
      {step === "start" && (
        <section>
          <h2>Before you lift the keg</h2>
          <p>
            {tap.beverageName ?? "A keg"} stands on this scale. Starting the check pauses its level
            so lifting it never counts as a pour.
          </p>
          <ActionForm
            {...bindings}
            action={action + "/start"}
            fields={fields}
            label="Start the check"
            after={
              <AdminLink class={secondary} href={tap.href}>
                Cancel
              </AdminLink>
            }
          />
        </section>
      )}
      {step === "empty" && (
        <section>
          <h2>1. Take everything off the scale</h2>
          {readout}
          <ActionForm
            {...bindings}
            action={action + "/empty"}
            fields={fields}
            label="The scale is empty"
            disabled={currentReading === null || currentReading.state === "No reading"}
          >
            {currentReading?.couldBeKeg && (
              <>
                <p class="warning">
                  That is as heavy as a keg. Lift everything off first, or this check will set the
                  scale wrong.
                </p>
                <Toggle name="nothingOn" required>
                  Nothing is on the scale. It is just wrong.
                </Toggle>
              </>
            )}
            <Toggle name="anyway">Use it anyway, if it never gets steady</Toggle>
          </ActionForm>
        </section>
      )}
      {step === "known" && (
        <section>
          <h2>2. Put the known weight on it</h2>
          <p>
            A dumbbell works. So does a bucket of water you weighed on a kitchen or bathroom scale.
          </p>
          {readout}
          <ActionForm
            {...bindings}
            action={action + "/known"}
            fields={{ ...fields, empty: String(view.empty), units: view.units.system }}
            label="Compare"
            disabled={currentReading === null || currentReading.state === "No reading"}
          >
            <Field label={`It weighs (${view.units.weight})`}>
              <input
                name="known"
                type="number"
                min="0.01"
                step="any"
                inputMode="decimal"
                required
              />
            </Field>
            <Toggle name="anyway">Use it anyway, if it never gets steady</Toggle>
          </ActionForm>
        </section>
      )}
      {step === "result" && result && (
        <section>
          <h2>{result.isRight ? "Your scale is right" : "Your scale is off"}</h2>
          <dl class="key-value-list">
            <div>
              <dt>With nothing on it</dt>
              <dd>{result.emptyLabel}</dd>
            </div>
            <div>
              <dt>With {result.knownLabel} on it</dt>
              <dd>{result.shownLabel}</dd>
            </div>
          </dl>
          {result.isLight && (
            <p class="warning">
              That weight is light for a scale that carries a full keg. 10 lb (5 kg) or more gives a
              better answer.
            </p>
          )}
          {!result.isRight &&
            (result.before ? (
              <>
                <p>Leave the weight on the scale so you can see the difference.</p>
                <ActionForm
                  {...bindings}
                  action={action + "/correct"}
                  label="Save the correction"
                  fields={{
                    ...fields,
                    empty: String(view.empty),
                    loaded: String(view.loaded),
                    known: String(view.knownG),
                  }}
                />
                <p class="muted">
                  This changes the mapping from scale {result.before.scale} to {result.scale} and
                  offset {result.before.offset} to {result.offset}.
                </p>
              </>
            ) : (
              <>
                <p>Correct the numbers on the device itself.</p>
                <ol>
                  {result.zeroIsOff && (
                    <li>With nothing on it, set its zero (often called “tare”).</li>
                  )}
                  <li>
                    Multiply its calibration factor by{" "}
                    <strong class="code-text">{result.factor}</strong>. If the device divides by its
                    factor, divide instead.
                  </li>
                  <li>
                    <AdminLink href={view.startOverHref}>Check it again</AdminLink>.
                  </li>
                </ol>
              </>
            ))}
        </section>
      )}
      {step === "verify" && (
        <section>
          <h2>3. See if it is right now</h2>
          <p>The known weight is still on the scale. The next few readings use the correction.</p>
          {readout}
        </section>
      )}
      {(tap.paused || step === "result" || step === "verify") && (
        <section>
          <h2>Finish</h2>
          <ActionForm
            {...bindings}
            action={action + "/done"}
            fields={{ pause: tap.pausedAt ?? "" }}
            label="Done"
            after={
              step !== "empty" &&
              step !== "none" && (
                <AdminLink class={secondary} href={view.startOverHref}>
                  Start over
                </AdminLink>
              )
            }
          >
            {tap.paused && (
              <p>
                Put the keg back first. Then the level starts fresh and the change does not count as
                a pour.
              </p>
            )}
          </ActionForm>
        </section>
      )}
    </>
  );
}
