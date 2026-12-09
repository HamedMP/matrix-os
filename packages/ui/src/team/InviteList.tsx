import type { CSSProperties } from "react";
import type { OrganizationGroup } from "@matrix-os/contracts";
import { Button } from "../Button.js";
import { describeInvite, type InviteAction, type InviteListEntry, type InviteRowView } from "./invite-model.js";

/** Frame L8.2 Invites · pending, expired and link (3186:133711). */

const muted: CSSProperties = { color: "var(--matrix-muted-fg)", fontSize: 12 };
const TONE: Record<NonNullable<InviteRowView["badge"]>["tone"], CSSProperties> = {
  warning: { background: "color-mix(in srgb, var(--matrix-warning, #f59e0b) 15%, transparent)", color: "var(--matrix-warning-fg, #b45309)" },
  danger: { background: "color-mix(in srgb, var(--matrix-destructive, #ef4444) 15%, transparent)", color: "var(--matrix-destructive, #b91c1c)" },
  success: { background: "color-mix(in srgb, var(--matrix-success, #22c55e) 15%, transparent)", color: "var(--matrix-success-fg, #15803d)" },
  neutral: { background: "var(--matrix-muted)", color: "var(--matrix-muted-fg)" },
};
const ACTION_LABEL: Record<InviteAction, string> = { resend: "Resend", revoke: "Revoke", copy: "Copy", undo: "Undo", review: "Review" };

export interface InviteListProps {
  entries: readonly InviteListEntry[];
  groups: readonly OrganizationGroup[];
  now: number;
  onAction(action: InviteAction, entry: InviteListEntry): void;
}

export function InviteList({ entries, groups, now, onAction }: InviteListProps) {
  return (
    <section aria-labelledby="team-invites-heading" style={{ marginTop: 24 }}>
      <h2 id="team-invites-heading" style={{ margin: 0, fontSize: 15, fontWeight: 600 }}>Invites</h2>
      <p style={{ ...muted, margin: "2px 0 10px" }}>Resending sends a fresh link and ends the old one.</p>
      {entries.length === 0 ? (
        <div style={{ ...muted, padding: 16, border: "1px solid var(--matrix-border)", borderRadius: "var(--matrix-radius-md)" }}>No pending invites</div>
      ) : (
        <ul style={{ listStyle: "none", margin: 0, padding: 0, border: "1px solid var(--matrix-border)", borderRadius: "var(--matrix-radius-md)" }}>
          {entries.map((entry) => {
            const row = describeInvite(entry, groups, now);
            return (
              <li key={row.id} data-testid="invite-row" style={{ display: "flex", alignItems: "center", gap: 10, padding: "10px 14px", borderTop: "1px solid var(--matrix-border)" }}>
                <span aria-hidden style={{ width: 22, height: 22, borderRadius: 999, display: "inline-flex", alignItems: "center", justifyContent: "center", background: "var(--matrix-muted)", fontSize: 11 }}>{row.marker}</span>
                <div style={{ flex: 1, minWidth: 0 }}>
                  <div style={{ fontSize: 13, overflow: "hidden", textOverflow: "ellipsis" }}>{row.title}</div>
                  <div style={muted}>{row.subtitle}{row.note ? ` · ${row.note}` : ""}</div>
                </div>
                {row.badge ? <span style={{ ...TONE[row.badge.tone], fontSize: 11, padding: "2px 6px", borderRadius: 4 }}>{row.badge.label}</span> : null}
                {row.actions.map((action) => (
                  <Button key={action} size="sm" variant="ghost" onClick={() => onAction(action, entry)}>{ACTION_LABEL[action]}</Button>
                ))}
              </li>
            );
          })}
        </ul>
      )}
    </section>
  );
}
