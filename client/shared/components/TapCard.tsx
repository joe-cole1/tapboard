import { useEffect, useId, useLayoutEffect, useRef, useState } from "preact/hooks";
import type {
  PublicDisplayDefaultsView,
  PublicTapCardView,
} from "../../../src/shared/web/dashboard.ts";
import type { PublicTapWarView } from "../../../src/shared/web/tap-wars.ts";
import { usePourPreview } from "./pour-preview.ts";
import { VesselSvg } from "./VesselSvg.tsx";

export function volume(ml: number, unit: "metric" | "us"): string {
  return unit === "metric" ? (ml / 1000).toFixed(1) + " L" : (ml / 3785.411784).toFixed(1) + " gal";
}
export function temperature(c: number, unit: "metric" | "us"): string {
  return unit === "metric" ? c.toFixed(1) + " °C" : ((c * 9) / 5 + 32).toFixed(1) + " °F";
}

function remaining(tap: PublicTapCardView, display: PublicDisplayDefaultsView): string {
  if (tap.waitingForMeasurement) return "";
  const { remainingMode, unitSystem } = display;
  if (remainingMode === "pints" && tap.remainingVolumeMl !== null)
    return (tap.remainingVolumeMl / 473.176473).toFixed(1) + " pints remaining";
  if (remainingMode === "pours" && !tap.statusMessage && tap.servingsRemaining !== null)
    return Math.max(0, Math.floor(tap.servingsRemaining)) + " pours remaining";
  if (remainingMode === "volume" && tap.remainingVolumeMl !== null && tap.capacityMl !== null)
    return volume(tap.remainingVolumeMl, unitSystem) + " / " + volume(tap.capacityMl, unitSystem);
  return tap.fillPercent === null ? "" : Math.round(tap.fillPercent) + "% remaining";
}

export function TapCard({
  tap,
  display,
  war,
  onVote,
  hidden,
  previewEnabled,
}: {
  readonly tap: PublicTapCardView;
  readonly display: PublicDisplayDefaultsView;
  readonly war?: PublicTapWarView | null | undefined;
  readonly onVote?: (war: PublicTapWarView, side: 1 | 2) => Promise<string>;
  readonly hidden?: boolean;
  readonly previewEnabled?: boolean;
}) {
  const id = useId();
  const copy = useRef<HTMLDivElement>(null);
  const description = useRef<HTMLParagraphElement>(null);
  useLayoutEffect(() => {
    const item = description.current;
    const bounds = copy.current;
    if (!item || !bounds || !tap.description) return;
    const fit = () => {
      delete item.dataset.lines;
      if (item.scrollWidth <= item.clientWidth) {
        item.style.removeProperty("--lines");
        return;
      }
      const lineHeight = Number.parseFloat(getComputedStyle(item).lineHeight);
      if (!(lineHeight > 0)) return;
      const lines = String(Math.max(1, Math.floor((item.clientHeight + 1) / lineHeight)));
      item.style.setProperty("--lines", lines);
      item.dataset.lines = lines;
    };
    const observer = new ResizeObserver(fit);
    observer.observe(bounds);
    fit();
    return () => observer.disconnect();
  }, [tap.description]);
  const { preview, handlers } = usePourPreview(previewEnabled === true);
  const [feedback, setFeedback] = useState("");
  const [fading, setFading] = useState(false);
  const feedbackTimer = useRef(0);
  useEffect(() => () => window.clearTimeout(feedbackTimer.current), []);
  const [pending, setPending] = useState(false);
  const side =
    war &&
    war.status !== "completed" &&
    [war.side1, war.side2].find(
      (candidate) => candidate.tapId === tap.id && candidate.isCardParticipant !== false,
    );
  const empty = tap.statusMessage === "Nothing on this Tap";
  const title = empty ? tap.statusMessage : tap.title || tap.beverageName || "";
  const story = tap.storyPath?.startsWith("/taps/") ? tap.storyPath : undefined;
  const label =
    (!empty && tap.accessibleLabel) ||
    (story ? title + " story" : "Tap " + tap.tapNumber + ", " + title);
  const style = [tap.metrics.find(({ key }) => key === "abv")?.value, tap.style]
    .filter(Boolean)
    .join(" · ");
  const metrics = tap.metrics.filter(({ key }) => key !== "abv");
  const current = !tap.statusMessage && !tap.pouring;
  const servings =
    current && tap.servingsRemaining !== null
      ? Math.max(0, Math.floor(tap.servingsRemaining))
      : null;
  const readout = remaining(tap, display);
  const describedBy = id + "-readings " + id + "-badges";
  const attributes = {
    "data-admin-pour-preview": previewEnabled || undefined,
    hidden: hidden === true,
    "data-tap-id": tap.id,
    "data-tap-number": tap.tapNumber,
    "data-health": tap.health,
    "data-tap-wars-participant": side ? side.side : undefined,
    "data-waiting-for-measurement": tap.waitingForMeasurement,
    "data-fill-percent": tap.fillPercent ?? undefined,
    "data-temperature-c": tap.temperatureC ?? undefined,
    "data-capacity-ml": tap.capacityMl ?? undefined,
    "data-remaining-volume-ml": tap.remainingVolumeMl ?? undefined,
    "data-servings-remaining": tap.statusMessage ? undefined : (tap.servingsRemaining ?? undefined),
    "aria-label": label,
    "aria-describedby": describedBy,
  };
  const content = (
    <>
      <div class="tap-title-row">
        <span class="tap-number-badge" aria-hidden="true" data-field="tap-number">
          {tap.tapNumber}
        </span>
        <h2 data-field="tap-name" data-long-name={title.length > 32 || undefined}>
          {title}
        </h2>
      </div>
      <div class="tap-copy" ref={copy}>
        <div class="tap-meta-row">
          <p class="meta tap-style-line" data-field="style-line" hidden={!style}>
            {style}
          </p>
        </div>
        <dl class="tap-metrics" data-field="metrics" hidden={!metrics.length}>
          {metrics.map((metric) => (
            <div key={metric.key} data-metric-key={metric.key}>
              <dt>{metric.label}</dt>
              <dd>{metric.value}</dd>
            </div>
          ))}
        </dl>
        <p class="description" ref={description} data-field="description" hidden={!tap.description}>
          {tap.description}
        </p>
        {war && side && (
          <div
            class="tap-wars-card-controls"
            data-tap-wars-card-controls
            data-war-id={war.id}
            data-war-status={war.status}
            data-war-side={side.side}
          >
            {war.canVote ? (
              <form
                class="tap-wars-vote-form"
                data-tap-wars-vote
                action={war.votePath}
                method="post"
                onSubmit={
                  onVote &&
                  ((event) => {
                    event.preventDefault();
                    if (pending) return;
                    setPending(true);
                    window.clearTimeout(feedbackTimer.current);
                    void onVote(war, side.side)
                      .then((message) => {
                        setFading(false);
                        setFeedback(message);
                        feedbackTimer.current = window.setTimeout(() => {
                          setFading(true);
                          feedbackTimer.current = window.setTimeout(() => setFeedback(""), 650);
                        }, 1000);
                      })
                      .finally(() => setPending(false));
                  })
                }
              >
                <input type="hidden" name="side" value={side.side} />
                <button
                  class="button button--primary button--touch"
                  type="submit"
                  aria-disabled={pending}
                >
                  Vote for this tap
                </button>
                <span
                  class={fading ? "tap-wars-vote-feedback is-fading" : "tap-wars-vote-feedback"}
                  aria-live="polite"
                  aria-atomic="true"
                  data-tap-wars-vote-status
                >
                  {feedback}
                </span>
              </form>
            ) : (
              <p class="tap-wars-card-paused">Voting paused</p>
            )}
          </div>
        )}
        <p class="temperature" data-field="temperature" hidden={tap.temperatureC === null}>
          {tap.temperatureC !== null && (
            <>
              <span data-unit="metric">{temperature(tap.temperatureC, "metric")}</span>
              <span data-unit="us">{temperature(tap.temperatureC, "us")}</span>
            </>
          )}
        </p>
      </div>
      <div class="tap-visual">
        <VesselSvg
          graphic={tap.graphic}
          fillPercent={tap.fillPercent}
          color={tap.displayColor}
          label={label}
        />
        <div class="tap-readings" id={id + "-readings"}>
          <p class="remaining-readout" data-field="remaining-readout" hidden={!readout}>
            {readout}
          </p>
          <p class="forecast" data-field="forecast">
            <span
              class="pour-status"
              data-pour-status
              aria-live="polite"
              hidden={!tap.pouring && !preview}
            >
              {(tap.pouring || preview) && "Now pouring"}
            </span>
            <span data-field="forecast-servings" hidden={servings === null}>
              {servings !== null && `${servings} ${servings === 1 ? "serving" : "servings"}`}
            </span>
            <span data-field="forecast-estimate" hidden={!current || !tap.estimate}>
              {current && tap.estimate}
            </span>
            <span data-field="forecast-status" hidden={empty || tap.pouring || !tap.statusMessage}>
              {tap.statusMessage}
            </span>
          </p>
        </div>
      </div>
      <div class="tap-badges" id={id + "-badges"} data-field="badges">
        {tap.health === "degraded" && (
          <span class="health-badge" data-field="health">
            <span class="health-dot" aria-hidden="true" />
            Needs attention
          </span>
        )}
        {tap.badges
          .filter((badge) => badge !== "new")
          .map((badge) => (
            <span
              key={badge}
              class={badge === "low" ? "tap-badge tap-badge--low" : "tap-badge tap-badge--featured"}
              data-tap-badge={badge}
            >
              {badge === "low" ? "Low" : "Featured"}
            </span>
          ))}
        {side && (
          <span class="tap-badge tap-badge--tap-wars" data-tap-wars-card-badge>
            Tap Wars
          </span>
        )}
      </div>
      {story && side && (
        <a
          class="tap-story-overlay"
          data-field="story-link"
          href={story}
          aria-label={label}
          aria-describedby={describedBy}
          aria-keyshortcuts={previewEnabled ? "Shift+Space" : undefined}
        />
      )}
    </>
  );
  return story && !side ? (
    <a
      class={
        tap.pouring ? "tap-card is-pouring" : preview ? "tap-card is-pour-preview" : "tap-card"
      }
      href={story}
      {...attributes}
      {...handlers}
      aria-keyshortcuts={previewEnabled ? "Shift+Space" : undefined}
    >
      {content}
    </a>
  ) : (
    <article
      class={
        tap.pouring ? "tap-card is-pouring" : preview ? "tap-card is-pour-preview" : "tap-card"
      }
      {...attributes}
      {...handlers}
      tabIndex={story ? -1 : 0}
      aria-keyshortcuts={previewEnabled && !story ? "Shift+Space" : undefined}
    >
      {content}
    </article>
  );
}
