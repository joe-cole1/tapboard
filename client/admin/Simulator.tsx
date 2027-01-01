import { useEffect, useState } from "preact/hooks";
import type { SimulationView } from "../../src/shared/web/admin-simulation.ts";
import { Choice } from "../shared/components/Choice.tsx";
import {
  ActionForm,
  Breadcrumb,
  danger,
  Field,
  primary,
  secondary,
  Toggle,
  useAction,
  type FormBindings,
} from "./forms.tsx";
import { Section } from "./parts.tsx";
import { interrupted, requestMessage } from "./session.ts";
import { AdminView, useWhileShown, type PageProps } from "./view.tsx";

const API = "/api/admin/simulation";

export function Simulator(page: PageProps) {
  return (
    <AdminView<SimulationView> {...page} resource={API} heading="Simulation" isLive={false}>
      {(view, bindings) => <Simulation view={view} {...bindings} />}
    </AdminView>
  );
}

function Simulation({ view, ...bindings }: FormBindings & { view: SimulationView }) {
  const { refresh } = bindings;
  // A second after each answer, so a slow one is never cut off by the next question.
  useEffect(() => {
    if (!view.enabled) return;
    const timer = window.setTimeout(() => {
      if (!document.hidden) refresh();
    }, 1000);
    return () => window.clearTimeout(timer);
  }, [view]);
  // Goes on after a failed answer, and when the page is shown again.
  useWhileShown(refresh);
  return (
    <>
      <Breadcrumb title="Simulation" />
      <header class="page-header">
        <h1>Simulation</h1>
        <p>
          Try Tapboard with sample Taps, beverages and kegs, and pour from a sample Tap to watch the
          dashboard update. Your simulation and its history are saved separately from your real
          setup.
        </p>
      </header>
      <div class="stack">
        <PowerSwitch view={view} api={bindings.api} />
        {view.enabled && (
          <a class={primary} href="/" target="_blank" rel="noopener">
            Open dashboard <span class="sr-only">in a new tab</span>{" "}
            <span aria-hidden="true">↗</span>
          </a>
        )}
      </div>
      {view.enabled && (
        <>
          <Section id="simulator-sensors" title="Simulated sensors">
            <div class="simulator-grid">
              {view.sensors.map((sensor) => (
                <Sensor
                  key={sensor.tapId}
                  sensor={sensor}
                  pour={view.pour}
                  isChanging={view.changing}
                  {...bindings}
                />
              ))}
            </div>
            <p class="muted simulator-help">
              Pause a sensor to stop its readings. Noise adds small changes to the weight between
              pours. To try weighing a keg or checking a scale, start on that page first, then
              change what is on the scale here.
            </p>
          </Section>
          <LiveState view={view} />
          <section class="simulator-reset" aria-labelledby="simulation-reset-heading">
            <div>
              <h2 id="simulation-reset-heading">Start fresh</h2>
              <p>
                Reset restores the original sample Taps, beverages and kegs. It replaces all changes
                and history in this simulation.
              </p>
            </div>
            <ActionForm
              {...bindings}
              leaves
              action={`${API}/actions/reset`}
              label="Reset simulation"
              submitClass={danger}
              disabled={view.changing}
            >
              <Toggle name="confirm" required>
                I want to replace my simulation and its history.
              </Toggle>
            </ActionForm>
          </section>
        </>
      )}
    </>
  );
}

function PowerSwitch({ view, api }: { view: SimulationView } & Pick<FormBindings, "api">) {
  const [error, setError] = useState("");
  return (
    <div class="stack">
      <button
        type="button"
        class="switch"
        role="switch"
        aria-checked={view.enabled}
        disabled={view.changing}
        onClick={() => {
          setError("");
          void api
            .switchWorkspace(view.enabled ? "live" : "simulation")
            .catch((failure: unknown) => {
              if (!interrupted(failure)) setError(requestMessage(failure));
            });
        }}
      >
        <span class="switch__control" aria-hidden="true" />
        Enable simulation
      </button>
      <p class="muted">
        {view.changing
          ? "Switching…"
          : view.enabled
            ? "Simulation is on. Open displays are showing your sample workspace, and sensor readings continue while this page is closed. Connections can't be added or changed here."
            : "Simulation is off. Your sample workspace is kept, so you can continue where you left off. Connections can't be added or changed in simulation."}
      </p>
      {error && (
        <p class="error" role="alert">
          {error}
        </p>
      )}
    </div>
  );
}

function Sensor({
  sensor,
  pour,
  isChanging,
  ...bindings
}: FormBindings & {
  sensor: SimulationView["sensors"][number];
  pour: SimulationView["pour"];
  isChanging: boolean;
}) {
  const { pending, notice, error, submit } = useAction(bindings);
  const { tapId, tapNumber } = sensor;
  const heading = `sensor-${tapId}`;
  const send = (action: string, fields: Record<string, string>) =>
    void submit(`${API}/actions/${action}`, { tapId, ...fields });
  const isPourBlocked = pending || sensor.pourBlocked;
  const isUnusual = sensor.loads.length > 0 && !sensor.loads[0]!.current;
  return (
    <article
      class="card simulator-sensor"
      data-simulation-sensor={tapId}
      data-sensor-online={String(sensor.online)}
      data-sensor-pouring={String(sensor.pouring)}
      data-sensor-state={sensor.status}
      aria-labelledby={heading}
      aria-busy={pending}
    >
      <header class="header-row simulator-sensor__header">
        <div>
          <p class="eyebrow">Tap {tapNumber}</p>
          <h3 id={heading}>{sensor.label}</h3>
        </div>
        <span class="simulator-sensor__status" data-sensor-status>
          <span class="simulator-sensor__dot" aria-hidden="true" />
          {sensor.statusLabel}
        </span>
      </header>
      <dl class="simulator-sensor__readings">
        <div>
          <dt>Remaining</dt>
          <dd data-sensor-volume>{sensor.remainingLabel}</dd>
        </div>
        <div>
          <dt>Temperature</dt>
          <dd>{sensor.temperatureLabel}</dd>
        </div>
      </dl>
      {sensor.error && <p class="error simulator-sensor__error">{sensor.error}</p>}
      <div
        class="simulator-pour-presets"
        role="group"
        aria-label={`Quick pours for Tap ${tapNumber}`}
      >
        {pour.presets.map((amount) => (
          <button
            key={amount}
            type="button"
            class={secondary}
            disabled={isPourBlocked}
            aria-label={`Pour ${amount} ${pour.unit} from Tap ${tapNumber}`}
            onClick={() => send("pour", { [pour.field]: String(amount) })}
          >
            {amount} {pour.unit}
          </button>
        ))}
      </div>
      <form
        class="form simulator-custom-pour"
        onSubmit={(event) => {
          event.preventDefault();
          const amount = new FormData(event.currentTarget).get("amount");
          if (typeof amount === "string") send("pour", { [pour.field]: amount });
        }}
      >
        <label class="field">
          <span>
            Custom pour <span class="sr-only">for Tap {tapNumber}</span>
          </span>
          <span class="simulator-custom-pour__input">
            <input
              name="amount"
              type="number"
              min={pour.minimum}
              max={pour.maximum}
              step="0.01"
              defaultValue={String(pour.custom)}
              inputMode="decimal"
              required
            />
            <span>{pour.unit}</span>
          </span>
        </label>
        <button type="submit" class={secondary} disabled={isPourBlocked}>
          Pour
        </button>
      </form>
      <div class="simulator-sensor__controls">
        {(
          [
            ["Online", sensor.online, "sensor", "online"],
            ["Noise", sensor.noiseEnabled, "noise", "enabled"],
          ] as const
        ).map(([label, isOn, action, field]) => (
          <button
            key={action}
            type="button"
            class="switch"
            role="switch"
            aria-checked={isOn}
            disabled={pending || isChanging}
            onClick={() => send(action, { [field]: String(!isOn) })}
          >
            <span class="switch__control" aria-hidden="true" />
            <span>
              {label}
              <span class="sr-only"> for Tap {tapNumber}</span>
            </span>
          </button>
        ))}
      </div>
      {sensor.loads.length > 0 && (
        <details class="disclosure" open={isUnusual || undefined}>
          <summary>On the scale</summary>
          <form
            class="form"
            onSubmit={(event) => {
              event.preventDefault();
              const load = new FormData(event.currentTarget).get("load");
              if (typeof load === "string") send("load", { load });
            }}
          >
            <Field label={`Standing on Tap ${tapNumber}'s scale`}>
              <select name="load">
                {sensor.loads.map((load) => (
                  <Choice key={load.value} value={load.value} selected={load.current}>
                    {load.label}
                  </Choice>
                ))}
              </select>
            </Field>
            <button type="submit" class={secondary} disabled={pending || isChanging}>
              Put it on
            </button>
          </form>
        </details>
      )}
      <output class="autosave-status" aria-live="polite">
        {notice}
      </output>
      {error && (
        <p class="error" role="alert">
          {error}
        </p>
      )}
    </article>
  );
}

function LiveState({ view }: { view: SimulationView }) {
  return (
    <Section
      id="simulator-messages"
      title="Live state"
      intro="What a connection with live state would get now: the last message about each sample Tap and the sample tank. Nothing leaves Tapboard."
    >
      {view.messages.length === 0 && (
        <p class="empty-state">No message yet. The first one comes in a few seconds.</p>
      )}
      <div class="stack">
        {view.messages.map((message, index) => (
          <details key={message.key} class="disclosure" open={index === 0 || undefined}>
            <summary>{message.label}</summary>
            <p class="muted">
              An MQTT broker would get it on <code>{message.topic}</code>
            </p>
            <Json label={`Live state of ${message.label}`} text={message.json} />
          </details>
        ))}
        {view.readAnswer && (
          <details class="disclosure">
            <summary>Answer to a read key</summary>
            <p class="muted">
              What your own program would get for these Taps. A real read key always gets your real
              taproom, also while the simulation is on.
            </p>
            <Json label="Answer to a read key" text={view.readAnswer} />
          </details>
        )}
      </div>
    </Section>
  );
}

function Json({ label, text }: { label: string; text: string }) {
  return (
    <pre class="message-preview" tabIndex={0} role="region" aria-label={label}>
      <code>{text}</code>
    </pre>
  );
}
