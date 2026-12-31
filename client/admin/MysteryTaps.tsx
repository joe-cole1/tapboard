import { useRef } from "preact/hooks";
import type { MysteryKeg, MysteryTapsView } from "../../src/shared/web/admin-tap-wars.ts";
import {
  ActionForm,
  AdminLink,
  Breadcrumb,
  primary,
  secondary,
  Toggle,
  type FormBindings,
} from "./forms.tsx";
import { Section } from "./parts.tsx";
import { AdminView, EVENTS, type PageProps } from "./view.tsx";

export function MysteryTaps(page: PageProps) {
  return (
    <AdminView<MysteryTapsView>
      {...page}
      resource="/api/admin/mystery-taps/view"
      heading="Mystery Taps"
    >
      {({ kegs, mysteryCount }, bindings) => (
        <>
          <Breadcrumb parents={[EVENTS]} title="Mystery Taps" />
          <header class="page-header">
            <h1>Mystery Taps</h1>
            <p>Hide what is in a keg, so guests taste it without knowing.</p>
          </header>
          <Section
            id="mystery-kegs"
            title="Filled Kegs"
            intro="Guests see “Mystery beer” On Deck and “Mystery Tap” on a Tap. A beverage that is still brewing has its own Mystery setting on its page."
            badge={{ label: `${mysteryCount} ${mysteryCount === 1 ? "mystery" : "mysteries"}` }}
          >
            {kegs.length === 0 ? (
              <div class="empty-state">
                <p>There is no Filled Keg to hide yet.</p>
                <AdminLink class={primary} href="/admin/keg-room/fills/new">
                  Add Filled Keg
                </AdminLink>
              </div>
            ) : (
              <table class="table table--wide">
                <caption class="sr-only">Filled Kegs and what guests see of them</caption>
                <thead>
                  <tr>
                    {["Filled Keg", "Where", "Guests see", "Mystery"].map((heading) => (
                      <th scope="col" key={heading}>
                        {heading}
                      </th>
                    ))}
                  </tr>
                </thead>
                <tbody>
                  {kegs.map((keg) => (
                    <KegRow key={keg.id} keg={keg} {...bindings} />
                  ))}
                </tbody>
              </table>
            )}
          </Section>
        </>
      )}
    </AdminView>
  );
}

function KegRow({ keg, ...bindings }: FormBindings & { keg: MysteryKeg }) {
  // Each row is a record of its own, with its own chain of saved revisions.
  const revision = useRef<FormBindings["revision"]["current"]>(undefined);
  return (
    <tr data-fill-id={keg.id}>
      <th scope="row">
        <AdminLink href={keg.href}>{keg.name}</AdminLink>
      </th>
      <td data-label="Where">{keg.where}</td>
      <td class="table__text" data-label="Guests see">
        {keg.guestsSee}
        {keg.revealHref && (
          <>
            <br />
            <AdminLink href={keg.revealHref}>
              Choose what to reveal<span class="sr-only"> about {keg.name}</span>
            </AdminLink>
          </>
        )}
      </td>
      <td>
        <ActionForm
          {...bindings}
          revision={revision}
          // The action answers with the Filled Keg's page. This one stays open.
          saved={bindings.refresh}
          action={`/api/admin/fills/${keg.id}/actions/mystery`}
          fields={{ updatedAt: keg.updatedAt, mystery: "false" }}
          label="Save Mystery"
          submitClass={secondary}
          class="cluster"
          autosave
        >
          <Toggle name="mystery" checked={keg.mystery}>
            Mystery<span class="sr-only"> for {keg.name}</span>
          </Toggle>
        </ActionForm>
      </td>
    </tr>
  );
}
