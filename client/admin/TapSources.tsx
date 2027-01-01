import type { SensorJob } from "../../src/shared/web/admin-taps.ts";
import { Choice } from "../shared/components/Choice.tsx";
import { ActionForm, Field, secondary, type FormBindings } from "./forms.tsx";

/** Which device does each job of a Tap, in the order they take over from each other. */
export function TapSources({
  tapId,
  updatedAt,
  jobs,
  ...bindings
}: FormBindings & { tapId: string; updatedAt: string; jobs: readonly SensorJob[] }) {
  if (jobs.length === 0) return <p>Sensor choices are unavailable.</p>;
  return (
    <ActionForm
      {...bindings}
      action={`/api/admin/taps/${encodeURIComponent(tapId)}/actions/authority`}
      fields={{ updatedAt }}
      label="Save sources"
      submitClass={secondary}
      autosave
    >
      <p class="muted">
        A device can do several jobs. A flow meter records pours while the scale shows how much is
        left. After changing either device, the next steady reading sets the new level.
      </p>
      <p class="muted">
        A second choice takes over after three readings are missed and at least a minute has passed.
        Home Assistant can keep showing an old value after a device goes quiet.
      </p>
      {jobs.map((job) => (
        <fieldset class="fieldset sensor-choices" key={job.label}>
          <legend>{job.label}</legend>
          {job.choices.map((choice) => (
            <Field key={choice.name} label={choice.label}>
              <select name={choice.name}>
                <option value="">None</option>
                {job.options.map((source) => (
                  <Choice key={source.id} value={source.id} selected={source.id === choice.value}>
                    {source.name}
                  </Choice>
                ))}
              </select>
            </Field>
          ))}
          {job.note.text && <p class="muted">{job.note.text}</p>}
        </fieldset>
      ))}
    </ActionForm>
  );
}
