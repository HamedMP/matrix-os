"use client";

import type { ApiToken, ExternalAction } from "@matrix-os/contracts/public-api";

export interface ActivityLogProps {
  items: ExternalAction[] | null;
  loading?: boolean;
  /** A per-computer failure; the rows that did load still render. */
  error?: string | null;
  tokens: ApiToken[];
  filterTokenId: string | null;
  onFilter(tokenId: string | null): void;
  onLoadMore?(): void;
  /** Older calls exist but the list stopped at its row cap. */
  capped?: boolean;
  onRevokeToken?(tokenId: string): void;
  computerLabel?(slot: string): string;
}

const PRIMARY = "var(--text-primary, var(--foreground, #171717))";
const SECONDARY = "var(--text-secondary, var(--muted-foreground, #737373))";
const LINE = "var(--border-default, #e5e5e5)";
const RESULT: Record<ExternalAction["result"], { label: string; color: string }> = {
  ok: { label: "ok", color: "#16a34a" }, denied: { label: "denied", color: "#dc2626" }, error: { label: "error", color: "#d97706" },
  pending: { label: "running", color: SECONDARY }, unknown: { label: "result unknown", color: SECONDARY },
};
const time = (iso: string) => new Date(iso).toLocaleTimeString("en-US", { hour: "2-digit", minute: "2-digit", second: "2-digit" });

/** External agent activity (22.3, spec 2773 K5): every call, denied ones included, filterable by token. */
export function ActivityLog(props: ActivityLogProps) {
  const hostLabel = props.computerLabel ?? ((slot: string) => slot);
  // Platform rows (computers.list, routing denials) aren't on a computer.
  const label = (slot: string) => (slot === "platform" ? "Matrix account" : hostLabel(slot));
  return (
    <div className="flex flex-col gap-2">
      <label className="flex items-center gap-2 text-[12px]" style={{ color: SECONDARY }}>
        Token
        <select value={props.filterTokenId ?? ""} onChange={(event) => props.onFilter(event.target.value || null)}
          className="rounded border px-1.5 py-0.5 text-[12px]" style={{ borderColor: LINE, color: PRIMARY }}>
          <option value="">All tokens</option>
          {props.tokens.map((token) => <option key={token.id} value={token.id}>{token.name}</option>)}
        </select>
      </label>
      {props.error ? <p role="alert" className="text-[12px]" style={{ color: SECONDARY }}>{props.error}</p> : null}
      {props.items === null ? (
        props.loading ? <div aria-label="Loading activity" className="h-16 animate-pulse rounded-lg motion-reduce:animate-none" style={{ background: "rgba(127,127,127,0.08)" }} /> : null
      ) : props.items.length === 0 ? (
        <p className="text-[12px]" style={{ color: SECONDARY }}>No outside agent has used Matrix yet</p>
      ) : (
        <table aria-label="External agent activity" className="w-full text-left text-[12px]" style={{ color: PRIMARY }}>
          <thead style={{ color: SECONDARY }}>
            <tr><th className="py-1 font-normal">Time</th><th className="font-normal">Token</th><th className="font-normal">Action</th><th className="font-normal">Computer</th><th className="font-normal">Result</th><th /></tr>
          </thead>
          <tbody>
            {props.items.map((row) => (
              <tr key={row.id} style={{ borderTop: `1px solid ${LINE}` }}>
                <td className="py-1.5 tabular-nums" style={{ color: SECONDARY }}>{time(row.at)}</td>
                <td>{row.tokenName}</td>
                <td><code>{row.operation}</code>{row.targetSummary ? <span style={{ color: SECONDARY }}> {row.targetSummary}</span> : null}</td>
                <td>{label(row.computer)}</td>
                <td style={{ color: RESULT[row.result].color }}>{RESULT[row.result].label}</td>
                <td className="text-right">
                  {props.onRevokeToken ? (
                    <button type="button" aria-label={`Revoke ${row.tokenName}`} onClick={() => props.onRevokeToken!(row.tokenId)} className="underline" style={{ color: SECONDARY }}>Revoke</button>
                  ) : null}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
      {props.items && props.items.length > 0 && props.onLoadMore ? (
        <button type="button" onClick={props.onLoadMore} className="self-start text-[12px] underline" style={{ color: SECONDARY }}>Older</button>
      ) : null}
      {props.capped ? (
        <p className="text-[12px]" style={{ color: SECONDARY }}>Showing the latest calls only. Filter by token to see older ones.</p>
      ) : null}
    </div>
  );
}
