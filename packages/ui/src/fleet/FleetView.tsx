import { useCallback, useEffect, useState, type CSSProperties } from "react";
import type { FleetView as FleetViewData } from "@matrix-os/contracts";
import { Button } from "../Button.js";
import type { TeamClient } from "../team/team-client.js";
import { fleetCards, fleetConnection, lastSeenLabel, OFFLINE_AFTER_MS, statusLabel } from "./fleet-view-model.js";

/** Frame 23.5 Customer fleet view (3123:71635). */

const POLL_MS = 15_000;
const muted: CSSProperties = { color: "var(--matrix-muted-fg)", fontSize: 12 };
const cardStyle: CSSProperties = { flex: 1, minWidth: 150, padding: 12, border: "1px solid var(--matrix-border)", borderRadius: "var(--matrix-radius-md)" };
const cell: CSSProperties = { padding: "8px 10px", borderTop: "1px solid var(--matrix-border)", fontSize: 13 };

function FleetHeaderActions({ onProvision, onHandOver }: { onProvision?: (() => void) | undefined; onHandOver?: (() => void) | undefined }) {
  return (
    <>
      {onProvision ? <Button size="sm" variant="secondary" onClick={onProvision}>+ Provision more</Button> : null}
      {onHandOver ? <Button size="sm" variant="ghost" onClick={onHandOver}>Hand over</Button> : null}
    </>
  );
}

export function FleetView({ client, organizationId, organizationName, fdeBadge, onProvision, onHandOver }: {
  client: TeamClient;
  organizationId: string;
  organizationName: string;
  fdeBadge?: string;
  onProvision?: () => void;
  /** An FDE with an active engagement: opens Hand over (23.7). */
  onHandOver?: () => void;
}) {
  const [view, setView] = useState<FleetViewData | null>(null);
  const [lastSuccessAt, setLastSuccessAt] = useState<number | null>(null);
  const [failingSince, setFailingSince] = useState<number | null>(null);
  const [now, setNow] = useState(() => Date.now());
  const [cursor, setCursor] = useState<string | undefined>(undefined);

  const load = useCallback(() => {
    let active = true;
    client.fleet.view(organizationId, cursor).then((next) => {
      if (!active) return;
      setView(next);
      setLastSuccessAt(Date.now());
      setFailingSince(null);
    }, (error: unknown) => {
      console.warn("[fleet] fleet view unavailable", error instanceof Error ? error.name : "UnknownError");
      if (active) setFailingSince((current) => current ?? Date.now());
    });
    return () => { active = false; };
  }, [client, cursor, organizationId]);

  // react-doctor-disable-next-line react-doctor/no-fetch-in-effect -- polled platform read (15 s) until the fleet stream exists; each run is cancelled on change.
  useEffect(() => {
    let cancel = load();
    const timer = setInterval(() => { cancel(); cancel = load(); }, POLL_MS);
    return () => { cancel(); clearInterval(timer); };
  }, [load]);

  useEffect(() => {
    if (failingSince === null) return;
    const timer = setInterval(() => setNow(Date.now()), 400);
    const stop = setTimeout(() => clearInterval(timer), OFFLINE_AFTER_MS + 500);
    return () => { clearInterval(timer); clearTimeout(stop); };
  }, [failingSince]);

  const connection = fleetConnection(lastSuccessAt, failingSince, now);
  return (
    <div style={{ padding: 20, color: "var(--matrix-fg)", fontFamily: "var(--matrix-font-sans)" }}>
      <header style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 8 }}>
        <div style={{ display: "flex", alignItems: "center", gap: 8 }}>
          <h1 style={{ fontSize: 16, margin: 0 }}>{organizationName} · fleet</h1>
          {fdeBadge ? <span style={{ ...muted, padding: "1px 6px", border: "1px solid var(--matrix-border)", borderRadius: 4 }}>{fdeBadge}</span> : null}
          {connection !== "live" ? <span role="status" style={muted}>{connection === "offline" ? "Offline · showing the last known fleet" : "Reconnecting…"}</span> : null}
        </div>
        <FleetHeaderActions onProvision={onProvision} onHandOver={onHandOver} />
      </header>
      {!view ? (connection === "offline" ? <p role="alert" style={{ ...muted, marginTop: 16 }}>Couldn't load the fleet · <Button size="sm" variant="ghost" onClick={() => { load(); }}>Retry</Button></p> : <p role="status" style={{ ...muted, marginTop: 16 }}>Loading…</p>) : (
        <>
          <div style={{ display: "flex", gap: 10, marginTop: 16, flexWrap: "wrap" }}>
            {fleetCards(view).map((card) => (
              <div key={card.label} style={cardStyle} data-testid="fleet-card">
                <div style={muted}>{card.label}</div>
                <div style={{ fontSize: 20, fontWeight: 600, marginTop: 4 }}>{card.value}</div>
                <div style={{ ...muted, color: card.tone === "warning" ? "var(--matrix-warning-fg, #b45309)" : muted.color }}>{card.detail}</div>
              </div>
            ))}
          </div>
          {view.rows.length === 0 ? (
            <div style={{ marginTop: 16, padding: 20, border: "1px solid var(--matrix-border)", borderRadius: "var(--matrix-radius-md)", textAlign: "center" }}>
              <p style={{ margin: 0, fontSize: 14 }}>No computers yet</p>
              {onProvision ? <div style={{ marginTop: 8 }}><Button size="sm" onClick={onProvision}>Provision computers</Button></div> : null}
            </div>
          ) : (
            <table style={{ width: "100%", marginTop: 16, borderCollapse: "collapse", border: "1px solid var(--matrix-border)" }}>
              <thead><tr style={{ ...muted, textAlign: "left" }}><th style={cell}>Computer</th><th style={cell}>Person</th><th style={cell}>Status</th><th style={cell}>Version</th><th style={cell}>CPU</th><th style={cell}>AI this month</th><th style={cell}>Last seen</th></tr></thead>
              <tbody>
                {view.rows.map((row) => (
                  <tr key={row.key} data-testid="fleet-row">
                    <td style={{ ...cell, fontFamily: "var(--matrix-font-mono, monospace)" }}>{row.computer ?? "—"}</td>
                    <td style={cell}>{row.person}</td>
                    <td style={cell}>{statusLabel(row.status)}</td>
                    <td style={cell}>{row.version ?? "—"}</td>
                    <td style={cell}>{row.cpuPercent === null ? "—" : `${row.cpuPercent}%`}</td>
                    <td style={cell}>{row.aiThisMonthUsd === null ? "—" : `$${row.aiThisMonthUsd.toFixed(2)}`}</td>
                    <td style={{ ...cell, ...muted }}>{lastSeenLabel(row.lastSeenAt, Date.now())}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}
          {view.nextCursor ? <div style={{ marginTop: 10 }}><Button size="sm" variant="ghost" onClick={() => setCursor(view.nextCursor)}>Next page</Button></div> : null}
        </>
      )}
    </div>
  );
}
