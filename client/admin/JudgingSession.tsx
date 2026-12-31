import type { ComponentChildren } from "preact";
import type {
  JudgeSheet,
  JudgeSheetView,
  JudgingModerationView,
  JudgingReview,
  JudgingSessionView,
} from "../../src/shared/web/admin-judging.ts";
import { Entry, JudgingReadout } from "../shared/JudgingForm.tsx";
import { JudgingResult } from "../shared/PartyResult.tsx";
import {
  ActionForm,
  AdminLink,
  Badge,
  Breadcrumb,
  danger,
  Field,
  primary,
  secondary,
  Toggle,
  type ActionReply,
  type FormBindings,
} from "./forms.tsx";
import { JudgingSheet } from "./JudgingSheet.tsx";
import { Section } from "./parts.tsx";
import { hasDraft } from "./sheet-drafts.ts";
import {
  api,
  JUDGING,
  NewerParty,
  PARTIES,
  ShareWithGuests,
  TASTINGS,
  useNewerParty,
} from "./TastingParties.tsx";
import { AdminView, useOpen, type PageProps } from "./view.tsx";

/** A judging session, one judge's scoresheet in it, and leaving that sheet out or taking it back. */
export function JudgingSession(page: PageProps) {
  const [root] = /^\/admin\/tasting-parties\/[^/]+/u.exec(page.path)!;
  const session = `${root}/judging`;
  const common = { ...page, resource: `${api(page.path)}/view`, isLive: false };
  if (page.path.startsWith(`${session}/sheet/`))
    return (
      <AdminView<JudgeSheetView> {...common} heading="Judge’s scoresheet">
        {(view) => <JudgeSheetPage view={view} path={page.path} session={session} />}
      </AdminView>
    );
  if (page.path !== session)
    return (
      <AdminView<JudgingModerationView> {...common} heading="BJCP scoresheet">
        {(view, bindings) => <Moderation view={view} session={session} {...bindings} />}
      </AdminView>
    );
  const query = new URLSearchParams(page.url.split("?")[1]);
  return (
    <AdminView<JudgingSessionView> {...common} heading="Judging session">
      {(view, bindings) => (
        <Session
          view={view}
          party={root}
          path={session}
          isPreviewing={query.get("preview") === "publish"}
          {...bindings}
        />
      )}
    </AdminView>
  );
}

/** Opens the session itself again after a save on one of its addresses with a query. */
function useSessionPage(): (reply: ActionReply) => void {
  const open = useOpen();
  return ({ path, notice = "" }) =>
    open(`${path}?${new URLSearchParams({ notice }).toString()}`, true);
}

type SessionProps = FormBindings & { view: JudgingSessionView; path: string };

const sheetKey = (path: string) => `host:${path.split("/").at(-2)!}`;

function Session({
  view,
  party,
  path,
  isPreviewing,
  ...bindings
}: SessionProps & { party: string; isPreviewing: boolean }) {
  const { beverage, judging, guest } = view;
  const review = judging?.review ?? null;
  const editor = judging?.host?.editor;
  // The host may be filling in a sheet, or comparing scores and deciding on them.
  const isHeld = !!editor || (review?.sheets.length ?? 0) > 0;
  const isBehind = useNewerParty({ ...bindings, path: party, view, isHeld });
  const newer = isBehind && (
    <NewerParty
      text={
        editor
          ? "This session changed. What you fill in stays."
          : "This session changed while you were reading it."
      }
      refresh={bindings.refresh}
    />
  );
  const heading = (
    <>
      <Breadcrumb parents={judging ? JUDGING : TASTINGS} title={beverage.name} />
      <header class="page-header">
        <h1>{beverage.name}</h1>
        <p>{judging ? "BJCP judging session" : "Tasting party participants"}</p>
      </header>
    </>
  );
  if (editor)
    return (
      <>
        {heading}
        <p>
          <AdminLink class="text-link" href={path}>
            Back to the session
          </AdminLink>
        </p>
        {newer}
        <HostSheet {...bindings} view={view} path={path} />
      </>
    );
  return (
    <>
      {heading}
      <div class="cluster">
        {judging && <Badge badge={judging.badge} />}
        <AdminLink class={secondary} href={`${party}/presentation`}>
          Open presentation
        </AdminLink>
        {view.partyHref && (
          <AdminLink class={secondary} href={view.partyHref}>
            Tasting party
          </AdminLink>
        )}
        <AdminLink
          class={secondary}
          href={`${PARTIES}?beverage=${beverage.id}${judging ? "&structured=1" : ""}`}
        >
          {judging ? "All sessions with this beverage" : "All parties with this beverage"}
        </AdminLink>
      </div>
      {judging && (
        <p class="muted">
          {judging.isBlind ? "Blind judging" : "Non-blind judging"} ·{" "}
          {judging.host ? "The host judges too" : "The host is not judging"}
        </p>
      )}
      {newer}
      {judging && <Entry entry={judging.entry} />}
      <details class="party-section">
        <summary>Evaluation context</summary>
        <dl class="key-value-list">
          {view.context.map(([label, value]) => (
            <div key={label}>
              <dt>{label}</dt>
              <dd>{value}</dd>
            </div>
          ))}
        </dl>
      </details>
      {guest && <ShareWithGuests guest={guest} />}
      {judging && <Scoring {...bindings} view={view} judging={judging} path={path} />}
      {review && judging && (
        <Review
          {...bindings}
          view={view}
          review={review}
          judging={judging}
          path={path}
          isPreviewing={isPreviewing}
        />
      )}
      <Participants {...bindings} view={view} path={path} />
      {view.activity.length > 0 && (
        <details class="disclosure party-section">
          <summary>Private activity</summary>
          <ul>
            {view.activity.map(({ at, text }, index) => (
              <li key={index}>
                {at} · {text}
              </li>
            ))}
          </ul>
        </details>
      )}
    </>
  );
}

/** One decision about the session. It holds for the session as the host sees it. */
function Control({
  view,
  path,
  act,
  label,
  fields,
  isDanger = false,
  confirm,
  children,
  submitClass = isDanger ? danger : secondary,
  ...bindings
}: SessionProps & {
  act: string;
  label: string;
  fields?: Readonly<Record<string, string>>;
  isDanger?: boolean;
  /** Asks in a dialog first. */
  confirm?: string;
  submitClass?: string;
  children?: ComponentChildren;
}) {
  return (
    <ActionForm
      {...bindings}
      action={`${api(path)}/actions/control`}
      label={label}
      submitClass={submitClass}
      fields={{
        act,
        expectedVersion: String(view.status.version),
        ...(confirm === undefined ? {} : { confirm: "true" }),
        ...fields,
      }}
      confirm={confirm}
      leaves="always"
      class={children ? "form" : "cluster"}
    >
      {children}
    </ActionForm>
  );
}

function HostSheet({ view, path, ...bindings }: SessionProps) {
  const saved = useSessionPage();
  const { entry, isOpen, host } = view.judging!;
  const editor = host!.editor!;
  const draft = sheetKey(path);
  const isKept = hasDraft(draft, editor.revision, host!.saves);
  return (
    <>
      <Entry entry={entry} />
      {!host!.canScore && (
        <p class="warning" role="status">
          {isOpen ? "This scoresheet can’t be changed." : "Scoring is closed."}
          {isKept && " What you filled in is kept on this device, but it can’t be submitted."}
        </p>
      )}
      {host!.canScore || isKept ? (
        <JudgingSheet
          {...bindings}
          editor={editor}
          action={`${api(path)}/actions/score`}
          draft={draft}
          saves={host!.saves}
          saved={saved}
        />
      ) : (
        editor.sheet && <JudgingReadout editor={editor} />
      )}
    </>
  );
}

type Judging = NonNullable<JudgingSessionView["judging"]>;

function Scoring({ judging, ...props }: SessionProps & { judging: Judging }) {
  const { host, isOpen, review } = judging;
  const { view, path } = props;
  if (!isOpen) return null;
  const isKept = host !== null && hasDraft(sheetKey(path), host.revision, host.saves);
  return (
    <Section
      class="party-section"
      id="session-scoring-title"
      title="Scoring"
      intro={`${view.participants.length} ${view.participants.length === 1 ? "participant" : "participants"} so far. Scoring closes when you close it, or 24 hours after the start.`}
    >
      {!review && (
        <p class="notice">
          Incoming scores are hidden until you submit your scoresheet or close scoring.
        </p>
      )}
      <div class="cluster">
        {host?.canScore && (
          <AdminLink class={host.revision ? secondary : primary} href={`${path}?host=1`}>
            {isKept
              ? "Continue my scoresheet"
              : host.revision
                ? "Edit my scoresheet"
                : "Judge this entry"}
          </AdminLink>
        )}
        <Control {...props} act="close" label="Close scoring" />
      </div>
      {!review && (
        <details class="disclosure">
          <summary>Show the scores before I submit</summary>
          <Control {...props} act="override" label="Show scores anyway">
            <Toggle name="confirm" required>
              Record that I viewed scores before submitting
            </Toggle>
          </Control>
        </details>
      )}
    </Section>
  );
}

function Review({
  review,
  judging,
  isPreviewing,
  ...props
}: SessionProps & { review: JudgingReview; judging: Judging; isPreviewing: boolean }) {
  const { path } = props;
  const leavePreview = useSessionPage();
  const { sheets, result, staged, publication, story, canApprove } = review;
  return (
    <>
      <Section
        class="party-section"
        id="session-review-title"
        title="Judging review"
        actions={result ? [{ label: "Print all accepted sheets", href: `${path}/print` }] : []}
      >
        {result ? (
          <JudgingResult result={result} categories={judging.categories}>
            <div>
              <dt>Median</dt>
              <dd>{result.median}</dd>
            </div>
            <div>
              <dt>Range</dt>
              <dd>
                {result.minimum}–{result.maximum}
              </dd>
            </div>
          </JudgingResult>
        ) : (
          <p class="muted">
            {sheets.length > 0
              ? "Every scoresheet is excluded."
              : judging.isOpen
                ? "No scoresheets yet."
                : "Scoring closed without any scoresheets."}
          </p>
        )}
        {review.isBelowCourtesy && (
          <p class="warning">At least one score is below the BJCP courtesy minimum of 13.</p>
        )}
        {sheets.length > 0 && (
          <div class="stack">
            {sheets.map((sheet) => (
              <Sheet
                key={sheet.id}
                {...props}
                sheet={sheet}
                canApprove={canApprove}
                isPublished={publication !== null}
              />
            ))}
          </div>
        )}
      </Section>
      {(staged || publication || review.canReject) && (
        <Publication {...props} review={review} isPreviewing={isPreviewing} />
      )}
      {(story.offer || story.state) && (
        <Section class="party-section" id="session-story-title" title="Story score">
          {story.state && (
            <p>
              {story.state === "hidden"
                ? "Moderation removed this session’s score from the Story."
                : "This session supplies the published Story score."}
            </p>
          )}
          {story.offer &&
            (isPreviewing ? (
              <div class="card party-section">
                <h3>Story preview</h3>
                <p>
                  <strong>{story.offer}</strong>
                </p>
                <Control
                  {...props}
                  done={(reply) => (reply.error ? props.done : leavePreview)(reply)}
                  act="publish"
                  label="Publish score to Story"
                  submitClass={primary}
                >
                  <Toggle name="confirm" required>
                    Publish this score for the beverage
                  </Toggle>
                </Control>
              </div>
            ) : (
              <p>
                <AdminLink class={secondary} href={`${path}?preview=publish`}>
                  Preview Story score
                </AdminLink>
              </p>
            ))}
          {story.state && (
            <Control {...props} act="unpublish" label="Remove Story score" isDanger>
              <Toggle name="confirm" required>
                Remove this score from the public Story
              </Toggle>
            </Control>
          )}
        </Section>
      )}
    </>
  );
}

function Publication({
  review,
  isPreviewing: _,
  ...props
}: SessionProps & { review: JudgingReview; isPreviewing: boolean }) {
  const { staged, publication, consensus, canReject } = review;
  return (
    <Section class="party-section" id="session-publish-title" title="Publish results">
      {publication && (
        <p class="notice">
          Publication {publication.version} · {publication.count}{" "}
          {publication.count === 1 ? "scoresheet" : "scoresheets"} included
        </p>
      )}
      {publication?.wideSpread && (
        <p class="warning">
          A spread of {publication.wideSpread} points may be worth discussing with the judges.
        </p>
      )}
      {!staged && review.canApprove && (
        <p class="muted">Approve a scoresheet to publish results.</p>
      )}
      {staged && (
        <Control
          {...props}
          act="publish_results"
          label={publication ? "Republish results" : "Publish results"}
          submitClass={primary}
        >
          <p>
            {staged.count} approved for the next publication.
            {staged.count < 3 && " Judges will only see their own scoresheets."}
          </p>
          <Toggle name="confirm" required>
            Publish the approved scoresheets to eligible guests
          </Toggle>
        </Control>
      )}
      {staged && staged.count >= 2 && (
        <details class="disclosure" open={consensus !== null}>
          <summary>
            {consensus === null ? "Set an agreed consensus" : `Agreed consensus · ${consensus}`}
          </summary>
          <Control {...props} act="consensus" label="Save consensus">
            <Field
              label="Agreed consensus (0–50)"
              help={`It replaces the average of the approved scores, ${staged.minimum}–${staged.maximum}.`}
            >
              <input
                name="consensus"
                type="number"
                min={0}
                max={50}
                step={1}
                required
                defaultValue={consensus === null ? "" : String(consensus)}
              />
            </Field>
            <Toggle name="confirm">Allow a consensus outside that range</Toggle>
          </Control>
        </details>
      )}
      {canReject && (
        <details class="disclosure">
          <summary>Reject this judging session</summary>
          <Control {...props} act="reject" label="Reject judging" isDanger>
            <Toggle name="confirm" required>
              Confirm the final judging decision
            </Toggle>
          </Control>
        </details>
      )}
    </Section>
  );
}

function Sheet({
  sheet,
  canApprove,
  isPublished,
  ...props
}: SessionProps & { sheet: JudgeSheet; canApprove: boolean; isPublished: boolean }) {
  const { path } = props;
  const fields = { evaluation: sheet.id };
  return (
    <article class="card" aria-label={`Scoresheet from ${sheet.judge}`}>
      <div class="header-row">
        <div>
          <h3>
            <AdminLink href={`${path}/sheet/${sheet.id}`}>{sheet.judge}</AdminLink> · {sheet.total}{" "}
            / 50
          </h3>
          <p class="muted">{sheet.provenance}</p>
        </div>
        {sheet.badge && <Badge badge={sheet.badge} />}
      </div>
      <div class="cluster">
        {sheet.isExcluded ? (
          isPublished ? (
            <AdminLink class={secondary} href={`${path}/restore/${sheet.id}`}>
              Restore scoresheet
            </AdminLink>
          ) : (
            <Control {...props} act="restore" label="Restore scoresheet" fields={fields} />
          )
        ) : (
          <>
            {canApprove && (
              <Control
                {...props}
                act={sheet.isApproved ? "unapprove_sheet" : "approve_sheet"}
                label={sheet.isApproved ? "Move back to review" : "Approve scoresheet"}
                fields={fields}
              />
            )}
            {sheet.canReopen && (
              <Control {...props} act="reopen" label="Reopen for correction" fields={fields} />
            )}
            <AdminLink class={secondary} href={`${path}/exclude/${sheet.id}`}>
              Exclude scoresheet
            </AdminLink>
          </>
        )}
      </div>
    </article>
  );
}

function Participants(props: SessionProps) {
  const { participants, access } = props.view;
  return (
    <Section
      class="party-section"
      id="session-participants-title"
      title="Participants and access"
      intro={access.text}
      badge={{ label: String(participants.length) }}
    >
      {!access.isRevoked && (
        <>
          {participants.length > 0 && (
            <table class="table">
              <caption class="sr-only">Participants</caption>
              <thead>
                <tr>
                  <th scope="col">Receipt</th>
                  <th scope="col">Access</th>
                  <th scope="col">
                    <span class="sr-only">Actions</span>
                  </th>
                </tr>
              </thead>
              <tbody>
                {participants.map(({ id, receipt, note, canRevoke }) => (
                  <tr key={id}>
                    <th scope="row">#{receipt}</th>
                    <td data-label="Access">{note}</td>
                    <td>
                      {canRevoke && (
                        <Control
                          {...props}
                          act="revoke"
                          label="Revoke access"
                          fields={{ participant: id }}
                          confirm={`Revoke the session and recovery link of participant #${receipt}?`}
                        />
                      )}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}
          <details class="disclosure">
            <summary>Revoke all guest access</summary>
            <Control {...props} act="revoke" label="Revoke all guest access" isDanger>
              <Toggle name="confirm" required>
                Revoke all guest sessions and recovery links
              </Toggle>
            </Control>
          </details>
        </>
      )}
    </Section>
  );
}

function sheetTrail(beverage: { name: string }, session: string) {
  return [...JUDGING, { label: beverage.name, href: session }];
}

function Moderation({
  view,
  session,
  ...bindings
}: FormBindings & { view: JudgingModerationView; session: string }) {
  const { act, beverage, judge, effects, notes } = view;
  const isRestore = act === "restore";
  return (
    <>
      <Breadcrumb
        parents={sheetTrail(beverage, session)}
        title={isRestore ? "Restore scoresheet" : "Exclude scoresheet"}
      />
      <header class="page-header">
        <h1>{isRestore ? "Restore this scoresheet?" : "Exclude this scoresheet?"}</h1>
        <p>From {judge}</p>
      </header>
      <table class="table">
        <caption class="sr-only">
          {isRestore ? "Effect of restoring this sheet" : "Effect of excluding this sheet"}
        </caption>
        <thead>
          <tr>
            <th scope="col">Result</th>
            <th scope="col">Now</th>
            <th scope="col">After</th>
          </tr>
        </thead>
        <tbody>
          {effects.map(({ label, current, after }) => (
            <tr key={label}>
              <th scope="row">{label}</th>
              <td data-label="Now">{current}</td>
              <td data-label="After">{after}</td>
            </tr>
          ))}
        </tbody>
      </table>
      {notes.map(({ text, isWarning }) => (
        <p key={text} class={isWarning ? "warning" : undefined}>
          {text}
        </p>
      ))}
      <ActionForm
        {...bindings}
        action={`${api(session)}/actions/control`}
        label={isRestore ? "Restore scoresheet" : "Exclude scoresheet"}
        submitClass={isRestore ? primary : danger}
        fields={{ act, evaluation: view.evaluation, expectedVersion: String(view.version) }}
        after={
          <AdminLink class={secondary} href={session}>
            Cancel
          </AdminLink>
        }
      >
        {!isRestore && (
          <Field label="Private reason">
            <textarea name="reason" required maxLength={1000} />
          </Field>
        )}
        <Toggle name="confirm" required>
          {isRestore ? "Confirm restoration" : "Confirm exclusion"}
        </Toggle>
      </ActionForm>
    </>
  );
}

function JudgeSheetPage({
  view,
  path,
  session,
}: {
  view: JudgeSheetView;
  path: string;
  session: string;
}) {
  const { beverage, judge, readout, history, revision } = view;
  const id = path.split("/").at(-1)!;
  return (
    <>
      <Breadcrumb parents={sheetTrail(beverage, session)} title={judge} />
      <header class="page-header">
        <h1>{judge}</h1>
        <p>
          {beverage.name} · {view.provenance}
        </p>
      </header>
      <Entry entry={view.entry} />
      <JudgingReadout editor={readout} />
      <p>
        <AdminLink class={secondary} href={`${session}/print?sheet=${id}&revision=${revision}`}>
          Print evaluation
        </AdminLink>
      </p>
      <Section class="party-section" id="sheet-history-title" title="Revision history">
        <ul>
          {history.map((item) => (
            <li key={item.revision}>
              <AdminLink
                class="text-link"
                href={`${path}?revision=${item.revision}`}
                current={item.revision === revision ? "true" : undefined}
              >
                Revision {item.revision} · {item.total} / 50 · {item.kind}
              </AdminLink>
            </li>
          ))}
        </ul>
      </Section>
    </>
  );
}
