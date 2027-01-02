import { useState } from "preact/hooks";
import type { PartyServing, PartyStartView } from "../../src/shared/web/admin-parties.ts";
import { actionKey } from "../shared/action-key.ts";
import {
  ActionForm,
  AdminLink,
  Breadcrumb,
  Field,
  secondary,
  Toggle,
  type FormBindings,
} from "./forms.tsx";
import { Section } from "./parts.tsx";
import { JUDGING, PARTIES, Retention } from "./party-parts.tsx";
import { PartyTable } from "./PartyTable.tsx";
import { EntryFields, StyleChoice } from "./SoloJudging.tsx";

/** What starts a judging session of one beverage. */
export function JudgingStart({
  view,
  choose,
  ...bindings
}: FormBindings & { view: PartyStartView; choose: (url: string) => void }) {
  const [isReady, setIsReady] = useState(false);
  const { beverage, judging, servings, parties } = view;
  const canStart = view.hasAddress && servings.some(({ openHref }) => openHref === null);
  return (
    <>
      <Breadcrumb parents={JUDGING} title={beverage.name} />
      <header class="page-header">
        <h1>Start a judging session</h1>
        <p>{beverage.name}</p>
      </header>
      <p>
        Guests join with a link or QR code. Scoring closes when you close it, or after 24 hours.
      </p>
      {!view.hasAddress && (
        <p class="warning">Configure Tapboard’s external origin before guests can join.</p>
      )}
      {canStart && (
        <section class="form" aria-label="Style">
          <p>Tapboard implements BJCP scoring independently, for tasting and education.</p>
          <StyleChoice
            setup={judging}
            ready={setIsReady}
            choose={({ format, styleId }) => {
              const query = new URLSearchParams({
                beverage: beverage.id,
                structured: "1",
                format,
                styleId,
              });
              const next = `${PARTIES}?${query.toString()}`;
              history.replaceState(history.state, "", next);
              choose(next);
            }}
          />
        </section>
      )}
      {servings.map((serving) => (
        <Section
          key={serving.fillId}
          class="party-section"
          id={`party-serving-${serving.fillId || "off-tap"}`}
          title={serving.label}
        >
          {serving.openHref !== null ? (
            <p>
              <AdminLink class={secondary} href={serving.openHref}>
                Open current session
              </AdminLink>
            </p>
          ) : (
            view.hasAddress &&
            judging.style && (
              <StartForm {...bindings} view={view} serving={serving} isReady={isReady} />
            )
          )}
        </Section>
      ))}
      {parties.length > 0 && (
        <Section class="party-section" id="parties-heading" title="Sessions with this beverage">
          <PartyTable parties={parties} caption="Judging sessions" />
        </Section>
      )}
    </>
  );
}

function StartForm({
  view,
  serving,
  isReady,
  ...bindings
}: FormBindings & { view: PartyStartView; serving: PartyServing; isReady: boolean }) {
  // A retry names the same party, so an answer that got lost never starts a second one.
  const [id] = useState(actionKey);
  const { judging, retentionDays } = view;
  return (
    <ActionForm
      {...bindings}
      action={`/api${PARTIES}/actions/start`}
      label="Start judging session"
      disabled={!isReady}
      leaves="always"
      fields={{
        id,
        beverage: view.beverage.id,
        fill: serving.fillId,
        structured: "1",
        format: judging.format,
        styleId: judging.style!.id,
      }}
    >
      {serving.isMystery ? (
        <p class="muted">Mystery hides the drink’s name and details.</p>
      ) : (
        <Toggle name="identity" checked>
          Show the name and details
          {serving.fillId && (
            <small>Hiding the name here leaves it visible on the tap display and Story.</small>
          )}
        </Toggle>
      )}
      <Field
        label="Blind judging"
        help="Judges never see engine predictions. Blind judging also hides the name and details until the results are published."
      >
        <select name="blind">
          <option value="1">On</option>
          <option value="0">Off</option>
        </select>
      </Field>
      <Toggle name="hostOptOut">I am not judging this session</Toggle>
      <EntryFields setup={judging} />
      <Retention days={retentionDays} />
      <p class="muted">These choices are fixed once the session starts.</p>
    </ActionForm>
  );
}
