import { useEffect, useState, type CSSProperties } from "react";
import type { OrgUsage } from "@matrix-os/contracts";
import { Button } from "../Button.js";
import { TeamClientError, type TeamClient } from "./team-client.js";
import { currentUsageMonth, deriveOrgAnalytics, monthLabel, shiftMonth } from "./org-analytics-model.js";

/** Frame 33.1 Org analytics (3138:85252), spec 2789 R-10: admins only, facts only. */

const muted: CSSProperties = { color: "var(--matrix-muted-fg)", fontSize: 12 };
const card: CSSProperties = { flex: 1, minWidth: 160, padding: 12, border: "1px solid var(--matrix-border)", borderRadius: "var(--matrix-radius-md)" };
const cell: CSSProperties = { padding: "8px 10px", borderTop: "1px solid var(--matrix-border)", fontSize: 13 };
const headCell: CSSProperties = { ...cell, ...muted, borderTop: 0 };

type Loaded = { usage: OrgUsage } | { failure: "forbidden" | "failed" } | null;

function useOrgUsage(client: TeamClient, organizationId: string, month: string | null) {
  const [loaded, setLoaded] = useState<Loaded>(null);
  // react-doctor-disable-next-line react-doctor/no-fetch-in-effect -- one platform read per org and month; a stale response is dropped.
  useEffect(() => {
    let active = true;
    client.usage.orgRoi(organizationId, month ?? undefined).then((usage) => {
      if (active) setLoaded({ usage });
    }, (error: unknown) => {
      console.warn("[team] org usage unavailable", error instanceof Error ? error.name : "UnknownError");
      if (active) setLoaded({ failure: error instanceof TeamClientError && error.kind === "forbidden" ? "forbidden" : "failed" });
    });
    return () => { active = false; };
  }, [client, organizationId, month]);
  return loaded;
}

function AnalyticsBody({ usage }: { usage: OrgUsage }) {
  const view = deriveOrgAnalytics(usage);
  if (view.kind === "empty") return <p role="status" style={{ ...muted, fontSize: 13 }}>{view.message}</p>;
  return (
    <>
      <div style={{ display: "flex", gap: 12, flexWrap: "wrap" }}>
        {view.cards.map((entry) => (
          <div key={entry.label} style={card}>
            <div style={muted}>{entry.label}</div>
            <div style={{ fontSize: 20, fontWeight: 600, margin: "4px 0" }}>{entry.value}</div>
            <div style={muted}>{entry.detail}</div>
          </div>
        ))}
      </div>
      <table style={{ width: "100%", borderCollapse: "collapse" }}>
        <thead>
          <tr>
            <th style={{ ...headCell, textAlign: "left" }}>Person</th>
            <th style={{ ...headCell, textAlign: "right" }}>Requests</th>
            <th style={{ ...headCell, textAlign: "right" }}>Spend</th>
          </tr>
        </thead>
        <tbody>
          {view.rows.map((row) => (
            <tr key={row.actorId}>
              <td style={cell}>{row.name}</td>
              <td style={{ ...cell, textAlign: "right" }}>{row.requests}</td>
              <td style={{ ...cell, textAlign: "right" }}>{row.spend}</td>
            </tr>
          ))}
        </tbody>
      </table>
      <p style={muted}>{view.note}</p>
    </>
  );
}

export function OrgAnalyticsTab({ client, organizationId, organizationName }: { client: TeamClient; organizationId: string; organizationName: string }) {
  const [month, setMonth] = useState<string | null>(null);
  const [thisMonth] = useState(() => currentUsageMonth(new Date()));
  const loaded = useOrgUsage(client, organizationId, month);
  const shown = loaded && "usage" in loaded ? loaded.usage.month : month;
  return (
    <section style={{ maxWidth: 820, margin: "0 auto", padding: "28px 24px", display: "grid", gap: 16 }}>
      <header style={{ display: "flex", alignItems: "center", gap: 8 }}>
        <h1 style={{ fontSize: 16, margin: 0, flex: 1 }}>{organizationName} · Analytics</h1>
        <Button size="sm" variant="ghost" disabled={!shown} onClick={() => shown && setMonth(shiftMonth(shown, -1))} aria-label="Previous month">‹</Button>
        <span style={{ fontSize: 13, minWidth: 110, textAlign: "center" }}>{shown ? monthLabel(shown) : ""}</span>
        <Button size="sm" variant="ghost" disabled={!shown || shown >= thisMonth} onClick={() => shown && setMonth(shiftMonth(shown, 1))} aria-label="Next month">›</Button>
      </header>
      {loaded === null ? <p role="status" style={muted}>Loading…</p> : null}
      {loaded && "failure" in loaded ? (
        <p role="alert" style={{ fontSize: 13 }}>{loaded.failure === "forbidden" ? "Only admins can see analytics." : "Couldn't load analytics · Retry"}</p>
      ) : null}
      {loaded && "usage" in loaded ? <AnalyticsBody usage={loaded.usage} /> : null}
    </section>
  );
}
