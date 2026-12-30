import { useEffect, useRef, useState } from "preact/hooks";
import type {
  PublicDashboardView,
  PublicDisplayDefaultsView,
  PublicHeaderView,
  PublicOnDeckView,
} from "../../src/shared/web/dashboard.ts";
import type { PublicTapWarView } from "../../src/shared/web/tap-wars.ts";
import { TapCard } from "../shared/components/TapCard.tsx";
import { TapWarsBanner } from "../shared/components/TapWarsBanner.tsx";

export function PublicHeader({
  header,
  offline,
  dashboard = false,
}: {
  readonly header: PublicHeaderView;
  readonly offline: boolean;
  readonly dashboard?: boolean;
}) {
  const Brand = dashboard ? "h1" : "p";
  return (
    <header class="public-header">
      <Brand class="public-header__brand">
        <a class="public-brand" href="/">
          {header.tapboardName}
        </a>
      </Brand>
      <div class="public-header-actions">
        <span class="offline-status" role="status" data-offline-status>
          {offline ? "Offline" : ""}
        </span>
        <a class="button button--secondary button--touch" href="/admin/system">
          Settings
        </a>
      </div>
    </header>
  );
}

export function SimulationBanner() {
  return (
    <div class="workspace-banner" role="note" aria-label="Simulation mode">
      <strong>Simulation</strong>
      <span>Sample workspace · saved separately</span>
      <a href="/admin/simulator">Simulation controls</a>
    </div>
  );
}

function useReducedMotion(): boolean {
  const [reduced, setReduced] = useState(
    () => matchMedia("(prefers-reduced-motion: reduce)").matches,
  );
  useEffect(() => {
    const media = matchMedia("(prefers-reduced-motion: reduce)");
    const update = () => setReduced(media.matches);
    media.addEventListener("change", update);
    return () => media.removeEventListener("change", update);
  }, []);
  return reduced;
}

function OnDeck({ items, brewing }: PublicOnDeckView) {
  const viewport = useRef<HTMLDivElement>(null);
  const reduced = useReducedMotion();
  const [paused, setPaused] = useState(false);
  const [overflows, setOverflows] = useState(false);
  useEffect(() => {
    const node = viewport.current;
    if (!node) return;
    const measure = () => setOverflows(node.scrollWidth > node.clientWidth + 1);
    const observer = new ResizeObserver(measure);
    observer.observe(node);
    if (node.firstElementChild) observer.observe(node.firstElementChild);
    measure();
    return () => observer.disconnect();
  }, [items, brewing]);
  useEffect(() => {
    const node = viewport.current;
    if (!node || reduced || paused || !overflows) return;
    let direction = 1;
    let holdUntil = 0;
    const hold = () => {
      holdUntil = Date.now() + 2000;
    };
    node.addEventListener("pointerdown", hold);
    node.addEventListener("wheel", hold, { passive: true });
    const timer = window.setInterval(() => {
      if (document.hidden || Date.now() < holdUntil || node.matches(":hover, :focus-within"))
        return;
      const limit = node.scrollWidth - node.clientWidth;
      if (
        (node.scrollLeft >= limit && direction === 1) ||
        (node.scrollLeft <= 0 && direction === -1)
      ) {
        direction *= -1;
        holdUntil = Date.now() + 1000;
        return;
      }
      node.scrollLeft += 2 * direction;
    }, 66);
    return () => {
      window.clearInterval(timer);
      node.removeEventListener("pointerdown", hold);
      node.removeEventListener("wheel", hold);
    };
  }, [paused, overflows, reduced]);
  return (
    <footer class="on-deck" data-on-deck hidden={!items.length && !brewing.length}>
      <h2 class="sr-only">Coming up</h2>
      <div
        class="on-deck-items"
        data-on-deck-viewport
        ref={viewport}
        tabIndex={0}
        role="group"
        aria-label="Coming up"
      >
        <div class="on-deck-track" data-on-deck-list>
          {items.length > 0 && (
            <section class="on-deck-group">
              <h3>On Deck:</h3>
              <ol>
                {items.map((item, index) => (
                  <li key={item.fillId} data-fill-id={item.fillId}>
                    <span class="on-deck-number" aria-hidden="true">
                      {index + 1}
                    </span>
                    <span>
                      <strong>{item.name}</strong>
                      {item.style && (
                        <>
                          {" "}
                          — <span>{item.style}</span>
                        </>
                      )}
                    </span>
                  </li>
                ))}
              </ol>
            </section>
          )}
          {brewing.map((group) => (
            <section class="on-deck-group" key={group.label}>
              <h3>{group.label}:</h3>
              <ul>
                {group.items.map((item, index) => (
                  <li key={index}>
                    <span>
                      <strong>{item.name}</strong>
                      {item.style && (
                        <>
                          {" "}
                          — <span>{item.style}</span>
                        </>
                      )}
                      {item.days && ", " + item.days}
                    </span>
                  </li>
                ))}
              </ul>
            </section>
          ))}
        </div>
      </div>
      <button
        class="button on-deck-toggle"
        data-on-deck-toggle
        type="button"
        aria-label={paused ? "Resume scrolling" : "Pause scrolling"}
        aria-pressed={paused}
        hidden={reduced || !overflows}
        onClick={() => setPaused(!paused)}
      >
        {paused ? "Resume" : "Pause"}
      </button>
    </footer>
  );
}

export function Dashboard({
  data,
  display,
  onVote,
  position,
  previewEnabled,
  pourStateKnown,
}: {
  readonly data: PublicDashboardView;
  readonly display: PublicDisplayDefaultsView;
  readonly onVote: (war: PublicTapWarView, side: 1 | 2) => Promise<string>;
  readonly position: string;
  readonly previewEnabled: boolean;
  readonly pourStateKnown: boolean;
}) {
  const reduced = useReducedMotion();
  const grid = useRef<HTMLDivElement>(null);
  const [page, setPage] = useState(0);
  const count = Math.ceil(data.taps.length / 6);
  const rotates = display.layoutMode === "rotation" && !reduced && count > 1;
  useEffect(() => {
    if (!rotates) return;
    const timer = window.setInterval(() => {
      if (
        !document.hidden &&
        !grid.current?.matches(":hover, :focus-within") &&
        !document.querySelector("dialog[open]")
      )
        setPage((current) => (current + 1) % count);
    }, 20_000);
    return () => window.clearInterval(timer);
  }, [rotates, count]);
  return (
    <main
      id="main-content"
      tabIndex={-1}
      data-admin-pour-preview={String(previewEnabled)}
      data-dashboard
      data-sse-path={data.ssePath}
      data-live-position={position}
    >
      <TapWarsBanner war={data.tapWars} />
      <section aria-label="Current taps">
        <div class="dashboard-empty" data-dashboard-empty hidden={data.taps.length > 0}>
          <h2>No Taps to display</h2>
          <p>Add Taps in Admin, or turn on Simulation to try sample data.</p>
          <a class="button button--secondary button--touch" href="/admin/simulator">
            Open Simulation
          </a>{" "}
          <a class="button button--secondary button--touch" href="/admin/taps">
            Open Taps
          </a>
        </div>
        <div class="tap-grid" ref={grid} data-tap-grid hidden={!data.taps.length}>
          {data.taps.map((tap, index) => (
            <TapCard
              key={tap.id}
              tap={!pourStateKnown && tap.pouring ? { ...tap, pouring: false } : tap}
              display={display}
              war={data.tapWars}
              onVote={onVote}
              previewEnabled={previewEnabled}
              hidden={rotates && Math.floor(index / 6) !== page % count}
            />
          ))}
        </div>
      </section>
      {rotates && (
        <nav class="cluster" aria-label="Tap pages">
          <button
            class="button button--secondary button--touch"
            onClick={() => setPage((page + count - 1) % count)}
          >
            Previous taps
          </button>
          <span role="status">
            {(page % count) + 1} of {count}
          </span>
          <button
            class="button button--secondary button--touch"
            onClick={() => setPage((page + 1) % count)}
          >
            Next taps
          </button>
        </nav>
      )}
      <OnDeck {...data.onDeck} />
    </main>
  );
}
