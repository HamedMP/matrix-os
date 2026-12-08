import { Fragment, useId, type ComponentProps, type ReactNode } from "react";
import { AgentRow, HarnessIcon } from "./AgentRow.js";
import { ProviderAccordion } from "./ProviderAccordion.js";

export type HarnessRow = ComponentProps<typeof AgentRow> & { paidThrough?: string; model?: string };

export function StudioRoutesTable({ rows, actions }: { rows: HarnessRow[]; actions?: ReactNode }) {
  const heading = useId();
  return <section className="matrix-ap-routes">
    <header>
      <div><h2 id={heading}>Harnesses and model routes</h2><p>One access source per harness.</p></div>
      {actions}
    </header>
    <div className="matrix-ap-routes-scroll">
      <table aria-labelledby={heading}>
        <thead><tr>{["Harness", "Paid through", "Default model", "Status"].map(label => <th scope="col" key={label}>{label}</th>)}</tr></thead>
        <tbody>{rows.map(row => {
          const details = `matrix-ap-details-${row.id}`;
          return <Fragment key={row.id}>
            <tr className="matrix-ap-route">
              <th scope="row"><button id={`${details}-trigger`} type="button" onClick={row.onToggle} aria-expanded={row.expanded} aria-controls={details}>
                <HarnessIcon harness={row.harness} />{row.name}
              </button></th>
              <td>{row.paidThrough ?? "—"}</td><td>{row.model ?? "—"}</td>
              <td><span className="matrix-ap-status-chip" data-state={row.status.toLowerCase().replaceAll(" ", "-")}><i aria-hidden="true" />{row.status}</span></td>
            </tr>
            <tr hidden={!row.expanded}><td colSpan={4}><ProviderAccordion id={details} expanded={row.expanded}>{row.children}</ProviderAccordion></td></tr>
          </Fragment>;
        })}</tbody>
      </table>
    </div>
  </section>;
}
