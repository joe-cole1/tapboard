import { useId } from "preact/hooks";
import { TASTING_AXES } from "../../../src/shared/story/flavor/recipe-flavor.ts";
import {
  hasFlavorProfileContent,
  type PublicFlavorProfile,
} from "../../../src/shared/story/profile.ts";

export function FlavorProfile({
  profile,
  summary,
  headingLevel = 2,
  headingId,
}: {
  readonly profile: PublicFlavorProfile | null | undefined;
  readonly summary?: string | null | undefined;
  readonly headingLevel?: 2 | 3;
  readonly headingId?: string;
}) {
  const generatedId = useId();
  const id = headingId ?? generatedId;
  if (!profile || !hasFlavorProfileContent(profile)) return null;
  const Heading = headingLevel === 3 ? "h3" : "h2";
  return (
    <section aria-labelledby={id}>
      <Heading id={id}>Flavor profile</Heading>
      {summary && <p>{summary}</p>}
      {profile.estimated && <p class="muted">Estimated from the recipe.</p>}
      {profile.words.length > 0 && (
        <ul class="flavor-notes">
          {profile.words.map((word) => (
            <li key={word}>
              {word[0]?.toUpperCase()}
              {word.slice(1)}
            </li>
          ))}
        </ul>
      )}
      {profile.axes.map((axis) => {
        const { stops } = TASTING_AXES[axis.key];
        return (
          <div class="flavor-result" key={axis.key}>
            <div class="taste-line">
              <span>{axis.label}</span>
              <strong>{axis.value}</strong>
            </div>
            <div class="taste-steps" aria-hidden="true">
              {stops.map((stop, index) => (
                <span
                  key={stop}
                  class={index === axis.stop ? "taste-brick taste-brick--chosen" : "taste-brick"}
                />
              ))}
            </div>
            <div class="taste-line muted">
              <small>{stops[0]}</small>
              <small>{stops[4]}</small>
            </div>
          </div>
        );
      })}
      {profile.processTags.length > 0 && (
        <ul class="flavor-process-tags" aria-label="Recorded process context">
          {profile.processTags.map((tag) => (
            <li key={tag}>{tag}</li>
          ))}
        </ul>
      )}
    </section>
  );
}
