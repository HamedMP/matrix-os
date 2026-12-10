import { Fragment, useId, useState, type ReactNode } from "react";
import type { ProviderHarnessKind } from "@matrix-os/contracts";
import { HarnessIcon } from "./AgentRow.js";
import { Button } from "../Button.js";
import { HarnessStatusPill } from "./HarnessStatusPill.js";
import { InfoTip } from "../studio/primitives/InfoTip.js";
import { AgentMark } from "../studio/primitives/AgentMark.js";
import type { AgentMarkKind } from "../studio/primitives/primitive-model.js";

/** One harness on the selected computer (WS-15's per-computer installation projection; unknown stays unknown). */
export interface HarnessCatalogRow {
  id: string;
  name: string;
  /** A known harness uses its artwork; others (Cursor, Kiro, Fx, Muse, ACP) the Figma letter mark `3512:248902`. */
  mark: { harness: ProviderHarnessKind } | { agent: AgentMarkKind } | { letter: string };
  /** `installed`: the snapshot runs it but active discovery didn't verify its path (WS-15). */
  /** `blocked`: installed, but the trust check rejected its folder (WS-15 safety opt-in). */
  /** `unknown`: the snapshot doesn't know and no check is running (renders '—', beside the settled 93.6 status). */
  discovery: { state: "checking" } | { state: "unknown" } | { state: "not_found_on_path" } | { state: "blocked" } | { state: "installed"; version?: string }
    | { state: "found"; version?: string; pathLabel?: string };
  models: { state: "discovering" } | { state: "unknown" } | { state: "live"; count: number };
  status: string;
}

const MAX_PATH = 512;

/** Figma 93.7 status tones: Ready green, Sign in orange, Discovering working with a spinner, the rest neutral. */
function found(row: HarnessCatalogRow, canSetPath: boolean): ReactNode {
  const { discovery } = row;
  if (discovery.state === "checking") return <span className="matrix-ap-catalog__muted">Checking…</span>;
  if (discovery.state === "unknown") return <span className="matrix-ap-catalog__muted">—</span>;
  if (discovery.state === "not_found_on_path") return <span className="matrix-ap-catalog__muted">Not found on PATH</span>;
  // ui-review t22n: what happened and what to do; never the path or file mode.
  if (discovery.state === "blocked") {
    return (
      <span className="matrix-ap-catalog__muted matrix-ap-catalog__blocked">
        Found, but not used: the file or its folder can be changed by other users.
        <InfoTip label={`How to fix ${row.name}'s location`}>
          {canSetPath
            ? "Install it in a folder only you can change, or use Set path to pick a copy that is. Then Refresh."
            : "Install it in a folder only you can change, then Refresh."}
        </InfoTip>
      </span>
    );
  }
  if (discovery.state === "installed") {
    return <span className="matrix-ap-catalog__muted">{discovery.version ? `Installed ${discovery.version}` : "Installed"} · path unverified</span>;
  }
  return <code>{[discovery.version, discovery.pathLabel].filter(Boolean).join(" · ") || "Found"}</code>;
}

function models(row: HarnessCatalogRow): string {
  if (row.models.state === "live") return `${row.models.count} · live`;
  return row.models.state === "discovering" || row.discovery.state === "checking" ? "Checking…" : "—";
}

/**
 * Settings › Harnesses (Figma 93.7 `3512:248904`): what is installed on this computer, where, how many models its CLI
 * reports and its status. A harness not on PATH offers Set path; the path is validated by the computer when saved.
 */
export function HarnessCatalogTable({ rows, onSetPath, onRefresh, refreshing = false }: {
  rows: readonly HarnessCatalogRow[];
  onSetPath?: (id: string, path: string) => void;
  onRefresh?: () => void;
  refreshing?: boolean;
}) {
  const heading = useId();
  const [editing, setEditing] = useState<string | null>(null);
  const [draft, setDraft] = useState("");
  const close = () => { setEditing(null); setDraft(""); };
  return (
    <section className="matrix-agents-providers matrix-ap-routes matrix-ap-catalog">
      <header>
        <div><h2 id={heading}>Harnesses on this computer</h2><p>Models come live from each CLI.</p></div>
        {onRefresh ? <Button tone="studio" size="sm" variant="outline" disabled={refreshing} onClick={onRefresh}>{refreshing ? "Refreshing…" : "Refresh"}</Button> : null}
      </header>
      <div className="matrix-ap-routes-scroll">
        <table aria-labelledby={heading}>
          <thead><tr>{["Harness", "Found", "Models", "Status"].map((label) => <th scope="col" key={label}>{label}</th>)}</tr></thead>
          <tbody>{rows.map((row) => {
            // A blocked executable needs a path too (WS-15): offer Set path like a missing one.
            const missing = row.discovery.state === "not_found_on_path" || row.discovery.state === "blocked";
            const open = editing === row.id;
            return (
              <Fragment key={row.id}>
                <tr className="matrix-ap-route matrix-ap-catalog__row" data-open={open ? "" : undefined}>
                  <th scope="row">
                    <span className="matrix-ap-catalog__name">
                      {"harness" in row.mark ? <HarnessIcon harness={row.mark.harness} />
                        : "agent" in row.mark ? <AgentMark agent={row.mark.agent} />
                        : <span className="matrix-ap-catalog__letter" aria-hidden="true">{row.mark.letter}</span>}
                      {row.name}
                    </span>
                  </th>
                  <td>{found(row, onSetPath !== undefined)}</td>
                  <td>{models(row)}</td>
                  <td>
                    {missing && onSetPath ? (
                      <Button tone="studio" size="sm" variant="outline" aria-label={`Set path for ${row.name}`} aria-expanded={open}
                        onClick={() => { setEditing(open ? null : row.id); setDraft(""); }}>Set path</Button>
                    ) : <HarnessStatusPill status={row.status} />}
                  </td>
                </tr>
                {open && onSetPath ? (
                  <tr className="matrix-ap-catalog__editor">
                    <td />
                    <td colSpan={3}>
                      <form onSubmit={(event) => {
                        event.preventDefault();
                        const path = draft.trim();
                        if (!path) return;
                        onSetPath(row.id, path);
                        close();
                      }}>
                        <input aria-label={`Path to ${row.name}`} autoFocus value={draft} maxLength={MAX_PATH} placeholder="~/tools/bin/…"
                          onChange={(event) => setDraft(event.target.value)} onKeyDown={(event) => { if (event.key === "Escape") close(); }} />
                        <Button tone="studio" size="sm" type="submit" disabled={!draft.trim()}>Save</Button>
                      </form>
                    </td>
                  </tr>
                ) : null}
              </Fragment>
            );
          })}</tbody>
        </table>
      </div>
    </section>
  );
}
