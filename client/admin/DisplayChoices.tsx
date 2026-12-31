import type { DisplayChoice, ThemeCardOption } from "../../src/shared/web/admin-display.ts";
import { Field, GroupError } from "./forms.tsx";

const FIRST_CUSTOM_COLOR = "#fbc02d";

interface Choices<Option> {
  options: readonly Option[];
  /** The chosen value. Empty follows the default theme. */
  selected: string;
  /** Offers "Use default", for a browser that can follow the default theme. */
  canInherit?: boolean;
}

export function ThemeCards({ options, selected, canInherit }: Choices<ThemeCardOption>) {
  return (
    <fieldset class="display-choice">
      <legend>Theme</legend>
      <div class="display-theme-cards">
        {canInherit && (
          <label class="display-theme-card display-theme-card--inherit">
            <Radio name="theme" value="" selected={selected} />
            <span class="display-theme-card__name">Use default</span>
          </label>
        )}
        {options.map((option) => (
          <label class="display-theme-card" key={option.value}>
            <Radio name="theme" value={option.value} selected={selected} />
            <ThemeCardArt option={option} />
            <span class={`display-theme-card__name display-font-preview--${option.font}`}>
              {option.label}
            </span>
          </label>
        ))}
      </div>
      <GroupError name="theme" />
    </fieldset>
  );
}

function ThemeCardArt({ option: { scenes } }: { option: ThemeCardOption }) {
  const width = 120 / scenes.length;
  const inner = width - 36;
  return (
    <svg class="display-theme-card__art" viewBox="0 0 120 72" aria-hidden="true">
      {scenes.map((scene, index) => (
        <g key={index} transform={`translate(${index * width} 0)`}>
          <rect width={width} height="72" fill={scene.background} />
          <rect
            x="10"
            y="12"
            width={width - 20}
            height="48"
            rx="5"
            fill={scene.surface}
            stroke={scene.border}
          />
          <rect x="18" y="21" width={inner * 0.7} height="6" rx="3" fill={scene.text} />
          <rect x="18" y="32" width={inner * 0.4} height="4" rx="2" fill={scene.muted} />
          <rect
            x="18"
            y="44"
            width={inner}
            height="6"
            rx="3"
            fill={scene.secondary}
            opacity="0.35"
          />
          <rect x="18" y="44" width={inner * 0.62} height="6" rx="3" fill={scene.accent} />
        </g>
      ))}
    </svg>
  );
}

export function FontCards({ options, selected, canInherit }: Choices<DisplayChoice>) {
  return (
    <fieldset class="display-choice">
      <legend>Font</legend>
      <div class="display-font-previews">
        {canInherit && (
          <label class="display-font-preview">
            <Radio name="font" value="" selected={selected} />
            <strong>Use default</strong>
          </label>
        )}
        {options.map(({ value, label }) => (
          <label class={`display-font-preview display-font-preview--${value}`} key={value}>
            <Radio name="font" value={value} selected={selected} />
            <strong>{label}</strong>
            <span>Hazardous Brews</span>
            <small>Northbound Pale Ale · 5.0%</small>
          </label>
        ))}
      </div>
      <GroupError name="font" />
    </fieldset>
  );
}

export function AccentPicker({
  options,
  selected,
  canInherit,
  customColor = FIRST_CUSTOM_COLOR,
}: Choices<DisplayChoice> & { customColor?: string | undefined }) {
  return (
    <fieldset class="display-choice display-accent-field">
      <legend>Accent color</legend>
      <div class="display-accent-options">
        {canInherit && <Accent value="" swatch="inherit" label="Use default" selected={selected} />}
        {options.map(({ value, label }) => (
          <Accent key={value} value={value} swatch={value} label={label} selected={selected} />
        ))}
        <Accent value="custom" swatch="custom" label="Custom" selected={selected} />
      </div>
      <GroupError name="accent" />
      <div class="display-accent-custom">
        <Field label="Custom color">
          <input
            type="color"
            name="accentCustom"
            defaultValue={customColor}
            data-accent-custom-color
          />
        </Field>
      </div>
    </fieldset>
  );
}

function Accent({
  value,
  swatch,
  label,
  selected,
}: {
  value: string;
  swatch: string;
  label: string;
  selected: string;
}) {
  return (
    <label class="display-accent-option">
      <Radio name="accent" value={value} selected={selected} />
      <span class={`display-accent-swatch display-accent-swatch--${swatch}`} aria-hidden="true" />
      <span>{label}</span>
    </label>
  );
}

function Radio({ name, value, selected }: { name: string; value: string; selected: string }) {
  return (
    <input
      class="sr-only"
      type="radio"
      name={name}
      value={value}
      defaultChecked={value === selected}
    />
  );
}

/** The accent that a form's radio buttons and color name together. */
export function chosenAccent(form: FormData): string {
  const accent = form.get(form.get("accent") === "custom" ? "accentCustom" : "accent");
  return typeof accent === "string" ? accent : "";
}
