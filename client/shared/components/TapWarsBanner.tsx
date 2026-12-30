import { useId, useRef } from "preact/hooks";
import type { PublicTapWarBannerView } from "../../../src/shared/web/tap-wars.ts";

function Meter({
  war,
  dialog = false,
}: {
  readonly war: PublicTapWarBannerView;
  readonly dialog?: boolean;
}) {
  const first = war.side1.percentage ?? 0;
  const second = war.side2.percentage ?? 0;
  const meterClass = dialog
    ? "tap-wars-meter tap-wars-dialog__meter"
    : "tap-wars-meter tap-wars-banner__meter";
  const label =
    war.totalVotes === 0
      ? `${war.side1.title} versus ${war.side2.title}. No votes yet.`
      : `Vote split: ${war.side1.title} ${first} percent; ${war.side2.title} ${second} percent.`;
  return (
    <div
      class={war.totalVotes === 0 ? meterClass + " is-neutral" : meterClass}
      role="img"
      data-tap-wars-meter={!dialog || undefined}
      data-tap-wars-dialog-meter={dialog || undefined}
      aria-label={label}
    >
      <svg viewBox="0 0 100 10" preserveAspectRatio="none" aria-hidden="true" focusable="false">
        <rect
          data-tap-wars-meter-side={!dialog ? 1 : undefined}
          data-tap-wars-dialog-meter-side={dialog ? 1 : undefined}
          x="0"
          y="0"
          width={first}
          height="10"
        />
        <rect
          data-tap-wars-meter-side={!dialog ? 2 : undefined}
          data-tap-wars-dialog-meter-side={dialog ? 2 : undefined}
          x={first}
          y="0"
          width={second}
          height="10"
        />
        <line
          data-tap-wars-meter-divider
          data-tap-wars-dialog-meter-divider={dialog || undefined}
          x1={first}
          x2={first}
          y1="0"
          y2="10"
          visibility={first && second ? "visible" : "hidden"}
        />
      </svg>
      {!dialog && (
        <div class="tap-wars-banner__labels" aria-hidden="true">
          {[war.side1, war.side2].map((side) => (
            <span key={side.side} class="tap-wars-banner__label" data-tap-wars-label={side.side}>
              <b class="tap-wars-banner__title" data-tap-wars-side={side.side}>
                {side.title}
              </b>
              <b class="tap-wars-banner__tap" data-tap-wars-tap={side.side}>
                Tap {side.tapNumber}
              </b>
              <span>·</span>
              <em data-tap-wars-percent={side.side}>
                {side.percentage === null ? "—" : side.percentage + "%"}
              </em>
            </span>
          ))}
        </div>
      )}
    </div>
  );
}

export function TapWarsBanner({
  war,
}: {
  readonly war?: PublicTapWarBannerView | null | undefined;
}) {
  const dialog = useRef<HTMLDialogElement>(null);
  const trigger = useRef<HTMLButtonElement>(null);
  const id = useId();
  if (!war) return <section id="tap-wars" data-tap-wars hidden />;
  const sides = [war.side1, war.side2];
  const winner = sides.find(({ side }) => side === war.winnerSide)?.title;
  const leader = sides.find(({ side }) => side === war.leaderSide)?.title;
  const headline =
    war.status === "active"
      ? "Tap Wars! Vote below"
      : war.status === "paused"
        ? "Tap Wars! Voting paused"
        : war.isTie
          ? "Tap Wars — it's a tie!"
          : `Tap Wars winner — ${winner}!`;
  const result =
    war.status === "completed"
      ? `Final result: ${war.isTie ? "Tie" : winner + " wins"}. Total votes: ${war.totalVotes}.`
      : war.totalVotes === 0
        ? "No votes yet."
        : `${war.isTie ? "Tie." : leader + " is currently leading."} Total votes: ${war.totalVotes}.`;
  return (
    <>
      <section
        class="tap-wars-banner"
        id="tap-wars"
        data-tap-wars
        aria-labelledby={id + "-headline"}
      >
        <div class="tap-wars-banner__copy">
          <strong id={id + "-headline"} data-tap-wars-status>
            {headline}
          </strong>
          <span data-tap-wars-message>{war.statusLabel}</span>
        </div>
        <Meter war={war} />
        <button
          type="button"
          ref={trigger}
          class="button button--primary button--touch tap-wars-banner__results"
          data-tap-wars-results
          aria-haspopup="dialog"
          onClick={() => dialog.current?.showModal()}
        >
          View results
        </button>
      </section>
      <dialog
        ref={dialog}
        class="tap-wars-dialog"
        data-tap-wars-dialog
        aria-labelledby={id + "-results"}
        onClose={() => trigger.current?.focus()}
      >
        <div class="header-row tap-wars-dialog__header">
          <div>
            <p class="eyebrow">Tap Wars</p>
            <h2 id={id + "-results"}>Results</h2>
          </div>
          <form method="dialog">
            <button
              class="button button--secondary button--touch"
              aria-label="Close Tap Wars results"
            >
              Close
            </button>
          </form>
        </div>
        <p class="tap-wars-dialog__status" data-tap-wars-dialog-status aria-live="polite">
          {result}
        </p>
        <dl class="tap-wars-dialog__results" data-tap-wars-dialog-results>
          {sides.map((side) => (
            <div key={side.side} data-tap-wars-dialog-side={side.side}>
              <dt>
                Tap {side.tapNumber} · {side.title}
              </dt>
              <dd>
                <strong>
                  {side.voteCount} {side.voteCount === 1 ? "vote" : "votes"}
                </strong>
                <span>{side.percentage === null ? "—" : side.percentage + "%"}</span>
              </dd>
            </div>
          ))}
        </dl>
        <Meter war={war} dialog />
      </dialog>
    </>
  );
}
