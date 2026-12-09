import { Fragment, useId, type ComponentProps, type ReactNode } from "react";
import type { ProviderSettingsSnapshot } from "@matrix-os/contracts";
import { AgentRow, HarnessIcon } from "./AgentRow.js";
import { ProviderAccordion } from "./ProviderAccordion.js";

export type HarnessRow = ComponentProps<typeof AgentRow> & { paidThrough?: string; loginHere?: string; signIn?: boolean; model?: string; modelProvider?: string; unavailable?: boolean; disabledRoute?: boolean };

type TableRow = Omit<HarnessRow, "onToggle" | "children"> & Partial<Pick<HarnessRow, "onToggle" | "children">>;

export function StudioDiscoveryPreview({ snapshot }: { snapshot: ProviderSettingsSnapshot }) {
  const saved = snapshot.harnesses.map(row => ({
    id: row.id, harness: row.harness, name: row.displayName, model: row.route.modelId, status: "Checking", expanded: false,
  }));
  const remaining = snapshot.harnessCatalog.filter(entry => !saved.some(row => row.harness === entry.harness))
    .map(entry => ({ id: `catalog:${entry.harness}`, harness: entry.harness, name: entry.displayName, status: "Checking", expanded: false }));
  return <div className="matrix-agents-providers" data-studio-routes="true">
    <StudioRoutesTable rows={[...saved, ...remaining]} checking />
  </div>;
}

export function StudioRoutesTable({ rows, actions, checking }: { rows: TableRow[]; actions?: ReactNode; checking?: boolean }) {
  const heading = useId();
  return <section className="matrix-ap-routes">
    <header>
      {/* Figma 93.6: each computer keeps its own logins. */}
      <div><h2 id={heading}>Harnesses on this computer</h2>
        <p role={checking ? "status" : undefined}>{checking ? "Checking agents on this computer…" : "Uses logins already on this computer."}</p></div>
      {actions}
    </header>
    <div className="matrix-ap-routes-scroll">
      <table aria-labelledby={heading}>
        <thead><tr>{["Harness", "Login here", "Default model", "Status"].map(label => <th scope="col" key={label}>{label}</th>)}</tr></thead>
        <tbody>{rows.map(row => {
          const details = `matrix-ap-details-${row.id}`;
          return <Fragment key={row.id}>
            <tr className="matrix-ap-route">
              <th scope="row"><button id={`${details}-trigger`} type="button" disabled={!row.onToggle} onClick={row.onToggle} aria-expanded={row.expanded} aria-controls={details} aria-describedby={`${details}-source ${details}-model ${details}-status`}>
                <HarnessIcon harness={row.harness} />{row.name}
              </button></th>
              <td id={`${details}-source`}>{row.loginHere ?? row.paidThrough ?? "—"}</td>
              <td id={`${details}-model`}><span className="matrix-ap-route-model" title={[row.model, row.modelProvider].filter(Boolean).join(" · ") || undefined}><span>{row.model ?? "—"}</span><small>{row.modelProvider}</small></span>{row.unavailable && <small>Route unavailable</small>}</td>
              <td id={`${details}-status`}>{row.signIn && row.onToggle && !row.expanded
                ? <button type="button" className="matrix-ap-signin-here" aria-label={`Sign in to ${row.name} here`} onClick={row.onToggle}>Sign in here</button>
                : <span className="matrix-ap-status-chip" data-state={row.status.toLowerCase().replaceAll(" ", "-")}><i aria-hidden="true" />{row.status}</span>}{row.disabledRoute && <small>Disabled</small>}</td>
            </tr>
            <tr className="matrix-ap-route-editor" aria-hidden={!row.expanded}><td colSpan={4}><ProviderAccordion id={details} expanded={row.expanded}>{row.children}</ProviderAccordion></td></tr>
          </Fragment>;
        })}</tbody>
      </table>
    </div>
  </section>;
}
