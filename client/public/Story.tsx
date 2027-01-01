import { useEffect, useLayoutEffect, useRef, useState } from "preact/hooks";
import type { StoryPageData, StoryResponse } from "../../src/shared/web/bootstrap.ts";
import { VesselSvg } from "../shared/components/VesselSvg.tsx";
import { temperature, volume } from "../shared/components/TapCard.tsx";
import { FlavorProfile } from "../shared/components/FlavorProfile.tsx";
import { postForm } from "./data.ts";
import { Facts, Recipe } from "./Recipe.tsx";

function Rating({
  tapId,
  story,
  query,
}: {
  readonly tapId: string;
  readonly story: StoryResponse;
  readonly query: URLSearchParams;
}) {
  const [pending, setPending] = useState(false);
  const { likes } = story;
  const [newLikes, setNewLikes] = useState("");
  // A newer Story has a newer count, or another keg's.
  useLayoutEffect(() => setNewLikes(""), [story]);
  const reset = useRef(0);
  useEffect(() => () => window.clearTimeout(reset.current), []);
  const [notice, setNotice] = useState(
    query.get("rated") === "yes"
      ? "Thanks!"
      : query.get("rated") === "no"
        ? "That could not be counted."
        : "",
  );
  const label = newLikes || (likes ? likes + (likes === 1 ? " like" : " likes") : "");
  const action = "/api/public/taps/" + encodeURIComponent(tapId) + "/ratings";
  return (
    <section class="story-rating" aria-labelledby="story-rating">
      <p class="story-rating__title" id="story-rating">
        What do you think?
      </p>
      <form
        class="cluster"
        action={action}
        method="post"
        data-story-rating
        onSubmit={(event) => {
          event.preventDefault();
          if (pending || !(event.submitter instanceof HTMLButtonElement)) return;
          const rating = event.submitter.value;
          setPending(true);
          void postForm(action, { rating })
            .then(async (response) => {
              if (!response.ok) throw new Error("Rating failed");
              const data = (await response.json()) as { likes: string };
              setNewLikes(data.likes);
              setNotice("Thanks!");
            })
            .catch(() => setNotice("That could not be counted."))
            .finally(() => {
              reset.current = window.setTimeout(() => {
                setNotice("");
                setPending(false);
              }, 1000);
            });
        }}
      >
        {[
          ["not_for_me", "😕", "Not for me"],
          ["good", "😋", "Good"],
          ["love_it", "😍", "Love it"],
        ].map(([value, emoji, text]) => (
          <button
            class="button button--secondary button--touch"
            type="submit"
            name="rating"
            value={value}
            aria-disabled={pending}
            key={value}
          >
            <span class="story-rating__emoji" aria-hidden="true">
              {emoji}
            </span>{" "}
            {text}
          </button>
        ))}
        <span class="story-rating__likes" data-rating-likes hidden={!label}>
          <span aria-hidden="true">❤️</span> <span data-rating-likes-text>{label}</span>
        </span>
        <span class="story-rating__answer" role="status" data-rating-status>
          {notice}
        </span>
      </form>
    </section>
  );
}

/** In the device's own time zone, because the public data doesn't carry the household's. */
const time = (at: string) =>
  new Intl.DateTimeFormat(undefined, { dateStyle: "medium", timeStyle: "short" }).format(
    new Date(at),
  );
/** A day without a time is the same day everywhere. */
const day = (date: string) =>
  new Intl.DateTimeFormat(undefined, { dateStyle: "medium", timeZone: "UTC" }).format(
    new Date(date),
  );

function CurrentFill({ story }: { readonly story: StoryResponse }) {
  const fill = story.currentFill;
  const {
    remainingVolumeMl,
    capacityMl,
    temperatureC,
    fillPercent,
    servingsRemaining: servings,
  } = fill;
  const measured = remainingVolumeMl !== null && capacityMl !== null;
  return (
    <section class="story-operations" aria-labelledby="story-fill">
      <h2 id="story-fill">Current fill</h2>
      <div class="fill-summary">
        <dl>
          {fill.fillDate && (
            <>
              <dt>Filled</dt>
              <dd>
                <time dateTime={fill.fillDate}>{day(fill.fillDate)}</time>
              </dd>
            </>
          )}
          {fill.assignedAt && (
            <>
              <dt>Assigned</dt>
              <dd>
                <time dateTime={fill.assignedAt}>{time(fill.assignedAt)}</time>
              </dd>
            </>
          )}
          {fillPercent !== null && (
            <>
              <dt>Remaining</dt>
              <dd>{fillPercent}%</dd>
            </>
          )}
          {measured && (
            <>
              <dt>Volume</dt>
              <dd data-field="volume">
                <span data-unit="metric">
                  {volume(remainingVolumeMl, "metric")} / {volume(capacityMl, "metric")}
                </span>
                <span data-unit="us">
                  {volume(remainingVolumeMl, "us")} / {volume(capacityMl, "us")}
                </span>
              </dd>
            </>
          )}
          {fill.statusMessage === null && servings !== null && (
            <>
              <dt>Servings</dt>
              <dd>{Math.max(0, Math.floor(servings))}</dd>
            </>
          )}
          {!fill.statusMessage && fill.estimate && (
            <>
              <dt>Forecast</dt>
              <dd>{fill.estimate}</dd>
            </>
          )}
          {temperatureC !== null && (
            <>
              <dt>Serving temperature</dt>
              <dd class="temperature" data-field="temperature">
                <span data-unit="metric">{temperature(temperatureC, "metric")}</span>
                <span data-unit="us">{temperature(temperatureC, "us")}</span>
              </dd>
            </>
          )}
        </dl>
        <VesselSvg
          graphic={story.vessel.graphic}
          fillPercent={fillPercent}
          color={story.vessel.displayColor}
          label={story.accessibleLabel}
        />
      </div>
      <p data-story-status hidden={!fill.statusMessage}>
        {fill.statusMessage}
      </p>
    </section>
  );
}

export function Story({
  data,
  search,
  position,
  operator,
}: {
  readonly data: StoryPageData;
  readonly search: string;
  readonly position: string;
  readonly operator: boolean;
}) {
  const { story, tapId } = data;
  const query = new URLSearchParams(search);
  useEffect(() => {
    if (operator) return;
    let touched = Date.now();
    const touch = () => {
      touched = Date.now();
    };
    const activity = [
      "pointerdown",
      "keydown",
      "scroll",
      "wheel",
      "touchmove",
      "focusin",
      "visibilitychange",
    ];
    for (const name of activity)
      document.addEventListener(name, touch, { passive: true, capture: true });
    const timer = window.setInterval(async () => {
      if (document.hidden || Date.now() - touched < 120_000) return;
      try {
        const response = await fetch("/healthz", { cache: "no-store" });
        if (response.ok && Date.now() - touched >= 120_000) location.replace("/");
      } catch {
        // Keep the Story on screen while the server is unavailable.
      }
    }, 1000);
    return () => {
      window.clearInterval(timer);
      for (const name of activity) document.removeEventListener(name, touch, true);
    };
  }, [tapId, operator]);
  if (!story)
    return (
      <main id="main-content" class="story-page" tabIndex={-1}>
        <p>
          <a class="story-back" href="/">
            ← Back
          </a>
        </p>
        <section aria-labelledby="story-not-found">
          <h1 id="story-not-found">Story unavailable</h1>
          <p>This tap story is not available.</p>
        </section>
      </main>
    );
  const p = story.presentation;
  const recipes = story.recipes
    ? [...(story.recipes.custom ? [story.recipes.custom] : []), ...story.recipes.sources]
    : [];
  return (
    <main
      id="main-content"
      class="story-page"
      tabIndex={-1}
      data-returns-to-dashboard={!operator || undefined}
      data-story
      data-tap-id={tapId}
      data-sse-path="/api/public/events"
      data-live-position={position}
    >
      <nav class="story-navigation" aria-label="Story navigation">
        <a class="story-back" href="/">
          ← Back
        </a>
        {recipes.length > 0 && (
          <a class="story-back" href="#story-recipes">
            View recipe
          </a>
        )}
        {query.has("tag") && (
          <a class="story-back" href={"/admin/login?next=%2Ft%2F" + story.tapNumber}>
            Admin
          </a>
        )}
      </nav>
      <Rating tapId={tapId} story={story} query={query} />
      <header class="story-header">
        <h1>
          Tap {story.tapNumber} · {story.title}
        </h1>
      </header>
      <section class="story-overview" aria-labelledby="story-overview">
        <div>
          <h2 id="story-overview">Overview</h2>
          <Facts
            items={[
              [
                "Type",
                p.beverageType
                  ? p.beverageType[0]?.toUpperCase() + p.beverageType.slice(1).replaceAll("_", " ")
                  : null,
              ],
              ["Style", p.style],
              ["ABV", p.abv === null ? null : p.abv + "%"],
              ["IBU", p.ibu],
              ["OG", p.og?.toFixed(3)],
              ["FG", p.fg?.toFixed(3)],
              ["SRM", p.srm],
            ]}
          />
          {p.description && <p>{p.description}</p>}
        </div>
      </section>
      {story.judging && (
        <section aria-labelledby="story-judging">
          <h2 id="story-judging">BJCP Scoring</h2>
          <p>
            <strong>{story.judging.score} / 50</strong> · {story.judging.classification}
          </p>
          <p>{story.judging.count} judges</p>
        </section>
      )}
      <FlavorProfile
        profile={story.flavorProfile}
        headingId="story-sensory"
        summary={p.description ? null : story.flavor?.summary}
      />
      <section aria-labelledby="story-recipes">
        <h2 id="story-recipes">Recipe</h2>
        {!story.recipes ? (
          <p>Recipe unavailable.</p>
        ) : !recipes.length ? (
          <p>No recipe details are available.</p>
        ) : (
          recipes.map((recipe, index) => (
            <Recipe
              key={index}
              recipe={recipe}
              title={story.title}
              beverageStyle={p.style}
              color={p.srm}
            />
          ))
        )}
      </section>
      {operator && <CurrentFill story={story} />}
    </main>
  );
}
