import type { TastingScreenView } from "../../src/shared/web/admin-parties.ts";
import { Credit } from "../shared/PartyResult.tsx";
import { capitalize, Glass, groupStop, ResultBar } from "../shared/TasteBars.tsx";
import { AdminLink, secondary, type FormBindings } from "./forms.tsx";
import { FullScreen, useFullScreen, useSettings } from "./party-parts.tsx";
import { useWhileShown } from "./view.tsx";

/** One beer of a tasting, for a screen that everybody in the room can see. */
export function TastingScreen({
  view,
  path,
  choose,
  ...bindings
}: FormBindings & { view: TastingScreenView; path: string; choose: (url: string) => void }) {
  const { join, beers, comparison, style } = view;
  useWhileShown(bindings.refresh);
  const isFull = useFullScreen();
  const words = comparison.group?.words ?? [];
  return (
    <div class="beer-screen">
      <div class="beer-screen__row">
        <div class="beer-head">
          {view.glass && <Glass glass={view.glass} />}
          <div>
            <h1>{view.title}</h1>
            <p class="muted" aria-live="polite">
              {view.facts}
            </p>
          </div>
        </div>
        {join && (
          <div class="beer-screen__join">
            <a class="text-link" href={join.link}>
              Scan to join
            </a>
            <img src={join.qr} alt="QR code to join the tasting" />
          </div>
        )}
      </div>
      <div class="beer-screen__result">
        {view.message && <p class="notice">{view.message}</p>}
        <div class="taste-bars">
          {comparison.bars.map((bar) => {
            const at = bar.result && groupStop(bar.result);
            return (
              <ResultBar key={bar.label} bar={bar} group={at}>
                {at !== undefined && <b class="taste-value">{bar.stops[Math.round(at)]}</b>}
              </ResultBar>
            );
          })}
        </div>
        {words.length > 0 && (
          <ul class="flavor-notes" aria-label="Flavor words">
            {words.map(({ word, count }) => (
              <li key={word}>
                {capitalize(word)} · {count}
              </li>
            ))}
          </ul>
        )}
      </div>
      <div class="beer-screen__row">
        {beers.length > 1 && (
          <nav aria-label="Beers of this tasting">
            <ul class="beer-strip">
              {beers.map(({ position, name, glass, count }) => (
                <li key={position}>
                  <a
                    href={`${path}?beer=${position}`}
                    aria-current={position === view.position ? "page" : undefined}
                    onClick={(event) => {
                      if (event.ctrlKey || event.metaKey || event.shiftKey) return;
                      // Stays on this page, so that full screen does too.
                      event.preventDefault();
                      event.stopPropagation();
                      choose(`${path}?beer=${position}`);
                    }}
                  >
                    {glass ? <Glass glass={glass} /> : <b>{position}</b>}
                    <span class="beer-strip__name">{name ?? `Beer ${position}`}</span>
                    <span>
                      {count} {count === 1 ? "answer" : "answers"}
                    </span>
                  </a>
                </li>
              ))}
            </ul>
          </nav>
        )}
        <div class="cluster">
          {view.settings && <Live settings={view.settings} host={view.backHref} {...bindings} />}
          <FullScreen isFull={isFull} />
          {!isFull && (
            <AdminLink class={secondary} href={view.backHref}>
              Close
            </AdminLink>
          )}
        </div>
      </div>
      {style && (
        <div>
          <p class="muted">The line under a bar marks what is usual for {style.name}.</p>
          <Credit source={style.source} />
        </div>
      )}
    </div>
  );
}

function Live({
  settings: saved,
  host,
  ...bindings
}: FormBindings & { settings: { readonly group: boolean }; host: string }) {
  const settings = useSettings(saved, { ...bindings, path: host });
  return (
    <>
      <label class="switch switch--touch">
        <input
          class="switch__control"
          type="checkbox"
          role="switch"
          checked={settings.isOn("group")}
          onChange={(event) => settings.change("group", event.currentTarget.checked)}
        />
        <span>Live results</span>
      </label>
      {settings.error && (
        <p class="error" role="alert">
          {settings.error}
        </p>
      )}
    </>
  );
}
