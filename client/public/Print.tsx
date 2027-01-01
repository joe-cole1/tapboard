import { useRef } from "preact/hooks";
import type { PrintedSheet, PrintPage } from "../../src/shared/web/party.ts";
import { Entry, JudgingReadout } from "../shared/JudgingForm.tsx";
import { JudgingResult, Spread } from "../shared/PartyResult.tsx";
import { usePrivatePage } from "./private-page.ts";

function Scoresheet({
  page: { name, date, entry, scoring, summary },
  printed: { kind, judge, ...printed },
}: {
  readonly page: PrintPage;
  readonly printed: PrintedSheet;
}) {
  const Title = summary ? "h2" : "h1";
  return (
    <article class={summary ? "judging-print-sheet" : undefined}>
      <Title>BJCP Scoresheet</Title>
      {name && <p>{name}</p>}
      <p>
        {date} · Revision {printed.revision} · {kind}
      </p>
      <Entry entry={entry} isPrinted />
      <p>
        Judge · {judge.displayName}
        {judge.status && " · " + judge.status}
      </p>
      {judge.credentials.length > 0 && <p>Self-reported · {judge.credentials.join(" · ")}</p>}
      {judge.email && <p>Email · {judge.email}</p>}
      {judge.bjcpId && <p>BJCP ID · {judge.bjcpId}</p>}
      <JudgingReadout editor={{ ...printed, scoring }} />
      <p>Tapboard’s independent implementation of BJCP scoring.</p>
    </article>
  );
}

export function Print({ page }: { readonly page: PrintPage }) {
  const main = useRef<HTMLElement>(null);
  usePrivatePage(main);
  const { name, options, summary, sheets } = page;
  return (
    <main ref={main} class="party-page taste-sheet" id="main-content" tabIndex={-1}>
      <form class="form judging-no-print" method="get">
        {options.sheet && <input type="hidden" name="sheet" value={options.sheet} />}
        {options.revision && <input type="hidden" name="revision" value={options.revision} />}
        <label class="choice">
          <input type="checkbox" name="email" value="1" defaultChecked={options.email} /> Include
          judge email
        </label>
        <label class="choice">
          <input type="checkbox" name="bjcpId" value="1" defaultChecked={options.bjcpId} /> Include
          BJCP ID
        </label>
        <div class="cluster">
          <button class="button button--secondary button--touch" type="submit">
            Apply print options
          </button>
          <button
            class="button button--primary button--touch"
            type="button"
            onClick={() => window.print()}
          >
            Print or save PDF
          </button>
        </div>
      </form>
      {summary && (
        <section>
          <h1>BJCP Scoring · Party summary</h1>
          {name && <p>{name}</p>}
          {summary.result && (
            <JudgingResult result={summary.result} categories={page.scoring.categories}>
              <Spread result={summary.result} />
            </JudgingResult>
          )}
        </section>
      )}
      {sheets.map((printed, index) => (
        <Scoresheet key={index} page={page} printed={printed} />
      ))}
    </main>
  );
}
