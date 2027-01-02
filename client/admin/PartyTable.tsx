import type { PartySummary } from "../../src/shared/web/admin-events.ts";
import { AdminLink, Badge } from "./forms.tsx";

/** Tasting parties or judging sessions, one row each. */
export function PartyTable({
  parties,
  caption,
  answers,
}: {
  parties: readonly PartySummary[];
  caption: string;
  /** What the guests of these parties send in. */
  answers: string;
}) {
  return (
    <table class="table table--wide">
      <caption class="sr-only">{caption}</caption>
      <thead>
        <tr>
          {["Beverage", "Status", "Started", "Guests", answers].map((heading) => (
            <th scope="col" key={heading}>
              {heading}
            </th>
          ))}
        </tr>
      </thead>
      <tbody>
        {parties.map((party) => (
          <tr key={party.id} data-party-id={party.id}>
            <th scope="row">
              <AdminLink href={party.href}>{party.name}</AdminLink>
              {party.presentationHref && (
                <>
                  <br />
                  <AdminLink href={party.presentationHref}>
                    Presentation and QR code<span class="sr-only"> for {party.name}</span>
                  </AdminLink>
                </>
              )}
            </th>
            <td class="table__text" data-label="Status">
              <Badge badge={party.badge} />
              {party.result && (
                <>
                  <br />
                  {party.result}
                </>
              )}
            </td>
            <td data-label="Started">{party.started}</td>
            <td data-label="Guests">{party.participants}</td>
            <td data-label={answers}>{party.answers}</td>
          </tr>
        ))}
      </tbody>
    </table>
  );
}
