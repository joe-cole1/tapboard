import type { JSX } from "preact";
import type { TapConfiguration, TapFormUnits } from "../../src/shared/web/admin-taps.ts";
import { Field } from "./forms.tsx";
import { Choice } from "../shared/components/Choice.tsx";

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
    <Field label={label}>
      <input type="number" name={name} min="0" step="any" defaultValue={value ?? ""} />
    </Field>
  );
  return (
    <>
      <input type="hidden" name="units" value={units.system} />
      <div class="auto-grid auto-grid--sm">
        <Field label="Tap number">
          <input
            name="tapNumber"
            type="number"
            min="1"
            max="1000000"
            defaultValue={number}
            required
          />
        </Field>
        {isNew && (
          <Field label="Name">
            <input name="name" maxLength={120} placeholder="Optional" />
          </Field>
        )}
        <Field label="On the display">
          <select name="enabled">
            <Choice value="true" selected={enabled}>
              Shown
            </Choice>
            <Choice value="false" selected={!enabled}>
              Hidden
            </Choice>
          </select>
        </Field>
        <Field label="Gas type">
          <input name="gasType" maxLength={64} defaultValue={configuration?.gasType ?? ""} />
        </Field>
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
      <Field label="Notes">
        <textarea
          name="notes"
          maxLength={2048}
          rows={4}
          defaultValue={configuration?.notes ?? ""}
        />
      </Field>
    </>
  );
}
