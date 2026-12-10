import { useCallback, useRef, useEffect, useState, type CSSProperties } from "react";
import { formatMicrousd, type SlackSpendPage, type SlackSpendRow } from "@matrix-os/contracts";
import type { MessagingClient } from "../messaging-client.js";
import { Button } from "../../Button.js";
import { MessagingSelect } from "../MessagingSelect.js";

/**
 * Spec 2795 B6 (R-S11), Figma 42.4 (3141:88506): spend by requester for a month (the current month and
 * the 12 before it), a usage bar per person (green below 50 %, amber from 50 %, red from 90 %, with the
 * percentage as its accessible label) and the Caps group. Members see only their own row.
 */
const CAP_CHOICES = [5_000_000, 10_000_000, 20_000_000, 50_000_000, 100_000_000];
const muted: CSSProperties = { fontSize: 12, color: "var(--studio-text-muted, var(--muted-foreground))" };
const box: CSSProperties = { border: "1px solid var(--studio-border-default, var(--border))", borderRadius: 14, overflow: "auto", marginBottom: 24 };
const rowStyle: CSSProperties = { display: "grid", gridTemplateColumns: "1.4fr 0.9fr 0.7fr 1.6fr 0.8fr", gap: 12, alignItems: "center", padding: "6px 14px", fontSize: 13 };

export function usageTone(share: number): "green" | "amber" | "red" {
  return share >= 0.9 ? "red" : share >= 0.5 ? "amber" : "green";
}
const TONE = { green: "var(--matrix-success, #1f9d55)", amber: "var(--matrix-warning, #d97706)", red: "var(--matrix-danger, #dc2626)" } as const;

function monthLabel(month: string): string {
  const [year, number] = month.split("-").map(Number);
  return new Date(Date.UTC(year!, number! - 1, 1)).toLocaleDateString(undefined, { month: "long", year: "numeric", timeZone: "UTC" });
}

function UsageBar({ row }: { row: SlackSpendRow }) {
  const share = row.capMicrousd > 0 ? Math.min(1, row.spendMicrousd / row.capMicrousd) : 1;
  const percent = Math.round(share * 100);
  return (
    <div style={{ position: "relative" }}>
      <div aria-hidden="true" style={{ height: 6, borderRadius: 999, background: "var(--studio-surface-chrome, var(--muted))", overflow: "hidden" }}>
        <div style={{ width: `${percent}%`, height: "100%", background: TONE[usageTone(share)] }} />
      </div>
      {/* The accessible value; the coloured bar above is decorative. */}
      <meter min={0} max={100} value={percent} aria-label={`${percent}% of cap used`}
        style={{ position: "absolute", width: 1, height: 1, opacity: 0, overflow: "hidden", left: 0, top: 0 }} />
    </div>
  );
}

export function SlackSpendTable({ client, teamId }: { client: MessagingClient; teamId: string }) {
  const [page, setPage] = useState<SlackSpendPage | null>(null);
  const [failed, setFailed] = useState(false);
  const [notice, setNotice] = useState<string | null>(null);
  // The month on screen: a slower response for another month never replaces it.
  const shownMonth = useRef<string | undefined>(undefined);
  const load = useCallback(async (month?: string) => {
    shownMonth.current = month;
    try {
      const next = await client.slack.spend.list(teamId, month);
      if (shownMonth.current !== month) return;
      shownMonth.current = next.month;
      setPage(next); setFailed(false);
    }
    catch (error: unknown) {
      console.warn("[messaging] Slack spend unavailable", error instanceof Error ? error.name : "UnknownError");
      setFailed(true);
    }
  }, [client, teamId]);
  useEffect(() => { void load(); }, [load]);

  const more = async () => {
    if (!page?.nextCursor) return;
    try {
      const next = await client.slack.spend.list(teamId, page.month, page.nextCursor);
      // Ignore a page for a month that is no longer shown; append to the latest state, not a stale copy.
      if (shownMonth.current !== page.month) return;
      setPage((current) => current && current.month === page.month ? { ...current, rows: [...current.rows, ...next.rows], nextCursor: next.nextCursor } : current);
    } catch (error: unknown) {
      console.warn("[messaging] more Slack spend unavailable", error instanceof Error ? error.name : "UnknownError");
      setNotice("Couldn't load more people. Try again.");
    }
  };
  const save = async (run: () => Promise<"ok" | "conflict">) => {
    setNotice(null);
    try {
      const result = await run();
      if (result === "conflict") setNotice("Changed elsewhere. Showing the latest caps.");
      await load(page?.month);
    } catch (error: unknown) {
      console.warn("[messaging] Slack cap save failed", error instanceof Error ? error.name : "UnknownError");
      setNotice("Couldn't save the cap. Try again.");
    }
  };

  if (failed) return <div role="alert"><p style={{ fontSize: 13 }}>Spend is unavailable right now.</p><Button size="sm" variant="secondary" type="button" onClick={() => void load(page?.month)}>Try again</Button></div>;
  if (!page) return <p style={{ fontSize: 13 }} aria-busy="true">Loading spend…</p>;
  return (
    <section aria-label="Slack spend">
      <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", marginBottom: 8 }}>
        <div>
          <h4 className="ms-slack-settings-heading" style={{ marginBottom: 0 }}>Spend by requester</h4>
          <p style={{ ...muted, margin: "2px 0 0" }}>Every Slack request is billed to the person who asked, with a monthly cap.</p>
        </div>
        <MessagingSelect tone="studio" label="Month" value={page.month} options={page.months.map((month) => ({ value: month, label: monthLabel(month) }))}
          onChange={(month) => void load(month)} />
      </div>
      {notice ? <p role="alert" style={{ fontSize: 12 }}>{notice}</p> : null}
      {page.rows.length === 0 ? (
        // Empty means empty: never "$0, under cap".
        <p style={{ ...box, padding: 14, fontSize: 13 }}>No Slack requests in {monthLabel(page.month)} yet.</p>
      ) : (
        <div style={box}>
          {page.rows.map((row, index) => (
            <div key={row.actorId} style={{ ...rowStyle, borderTop: index ? "1px solid var(--studio-border-default, var(--border))" : undefined }}>
              <span style={{ fontWeight: 500 }}>{row.name ?? "Member"}</span>
              <span style={muted}>{row.requests === 1 ? "1 request" : `${row.requests} requests`}</span>
              <span>{formatMicrousd(row.spendMicrousd)}{row.reservedMicrousd > 0 ? <span style={muted}> · billing…</span> : null}</span>
              <UsageBar row={row} />
              {page.canEdit ? (
                <MessagingSelect tone="studio" label={`Monthly cap for ${row.name ?? "this member"}`} value={row.customCap ? String(row.capMicrousd) : "default"}
                  displayValue={`cap ${formatMicrousd(row.capMicrousd).replace(/\.00$/, "")}`}
                  options={[{ value: "default", label: `Default (${formatMicrousd(page.policy.defaultCapMicrousd).replace(/\.00$/, "")})` },
                    ...CAP_CHOICES.map((cap) => ({ value: String(cap), label: `cap ${formatMicrousd(cap).replace(/\.00$/, "")}` }))]}
                  onChange={(value) => void save(() => client.slack.spend.setCap(teamId, row.actorId, value === "default" ? null : Number(value), row.revision))} />
              ) : <span style={muted}>{`cap ${formatMicrousd(row.capMicrousd).replace(/\.00$/, "")}`}</span>}
            </div>
          ))}
        </div>
      )}
      {page.nextCursor ? <Button size="sm" variant="secondary" type="button" onClick={() => void more()} style={{ marginBottom: 16 }}>Load more people</Button> : null}
      <h4 className="ms-slack-settings-heading">Caps</h4>
      <div style={box}>
        <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", padding: "12px 14px", fontSize: 13 }}>
          <span>Default monthly cap per person</span>
          {page.canEdit ? (
            <MessagingSelect tone="studio" label="Default monthly cap per person" value={String(page.policy.defaultCapMicrousd)}
              options={[...new Set([...CAP_CHOICES, page.policy.defaultCapMicrousd])].sort((a, b) => a - b).map((cap) => ({ value: String(cap), label: formatMicrousd(cap).replace(/\.00$/, "") }))}
              onChange={(value) => void save(() => client.slack.spend.setDefaultCap(teamId, Number(value), page.policy.revision))} />
          ) : <span>{formatMicrousd(page.policy.defaultCapMicrousd).replace(/\.00$/, "")}</span>}
        </div>
        <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", padding: "12px 14px", fontSize: 13, borderTop: "1px solid var(--studio-border-default, var(--border))" }}>
          <span>When a cap is reached</span>
          <span style={muted}>Refuse and suggest asking an admin</span>
        </div>
      </div>
    </section>
  );
}
