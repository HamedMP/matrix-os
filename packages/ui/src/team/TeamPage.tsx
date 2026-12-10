import type { CSSProperties, ReactNode } from "react";
import type { TeamMember } from "@matrix-os/contracts";
import { Link2, Plus, Users } from "lucide-react";
import { Button } from "../Button.js";
import { EmptyState } from "../studio/shell/EmptyState.js";
import { TeamRoster, type TeamRosterDetails } from "./TeamRoster.js";
import type { TeamPageView } from "./team-roster-model.js";

import "./team-page.css";

/** Frame 15.1 (3081:30306) people column and L6.2 (3185:127144) empty state. */

const page: CSSProperties = { display: "flex", flexDirection: "column", height: "100%", minHeight: 0, color: "var(--matrix-fg)", fontFamily: "var(--studio-font-sans, var(--matrix-font-sans))" };
const header: CSSProperties = { display: "flex", alignItems: "center", justifyContent: "space-between", gap: 16, padding: "20px 24px 12px", borderBottom: "1px solid var(--matrix-border)" };
const muted: CSSProperties = { color: "var(--matrix-muted-fg)", fontSize: 13 };
const avatar: CSSProperties = { display: "flex", alignItems: "center", justifyContent: "center", width: 36, height: 36, flexShrink: 0, borderRadius: "999px", background: "var(--matrix-accent, var(--matrix-muted))", color: "var(--matrix-accent-fg, var(--matrix-fg))", fontSize: 13, fontWeight: 600 };
export interface TeamPageProps {
  view: TeamPageView;
  studio?: boolean;
  onInvite?: () => void;
  onCopyInviteLink?: () => void;
  onRetry: () => void;
  onLoadMore?: () => void;
  onMessage?: (member: TeamMember) => void;
  details?: TeamRosterDetails;
  aside?: ReactNode;
}

function TeamHeader({ title, subtitle, actions }: { title: string; subtitle?: string; actions?: ReactNode }) {
  return (
    <header style={header}>
      <div style={{ display: "flex", alignItems: "baseline", gap: 10, minWidth: 0 }}>
        <h1 style={{ margin: 0, fontSize: 18, fontWeight: 600 }}>{title}</h1>
        {subtitle ? <span style={muted}>{subtitle}</span> : null}
      </div>
      {actions ? <div style={{ display: "flex", gap: 8, flexShrink: 0 }}>{actions}</div> : null}
    </header>
  );
}

const EMPTY_TITLE = "Invite your team";
const EMPTY_COPY = "Share boards, rabbits, and computers with your team.";
/** L6.2's small page header: "Team" with the organization name greyed beside it. */
const compactHeader: CSSProperties = { ...header, padding: "12px 24px" };

export function TeamEmptyState({ organizationName, canInvite, onInvite, onCopyInviteLink, studio = false }: {
  organizationName: string;
  canInvite: boolean;
  onInvite?: () => void;
  onCopyInviteLink?: () => void;
  studio?: boolean;
}) {
  const heading = (
    <header style={compactHeader}>
      <div style={{ display: "flex", alignItems: "baseline", gap: 8, minWidth: 0 }}>
        <h1 style={{ margin: 0, fontSize: 13, fontWeight: 600 }}>Team</h1>
        <span data-tone="muted" style={muted}>{organizationName}</span>
      </div>
    </header>
  );
  if (studio) {
    // Figma L6.2 (3185:127144) on the Studio empty state (3032:443): people icon in its circle, + Invite people, outlined Copy invite link.
    return (
      <div className="team-page" style={page} data-testid="team-empty">
        {heading}
        <EmptyState icon={Users} title={EMPTY_TITLE} description={EMPTY_COPY} actions={canInvite ? (
          <>
            <Button tone="studio" size="md" onClick={onInvite} disabled={!onInvite}><Plus aria-hidden />Invite people</Button>
            {onCopyInviteLink ? <Button tone="studio" variant="outline" size="md" onClick={onCopyInviteLink}><Link2 aria-hidden />Copy invite link</Button> : null}
          </>
        ) : undefined}>
          {canInvite ? null : <p style={{ ...muted, margin: 0 }}>Ask an admin to invite people.</p>}
        </EmptyState>
      </div>
    );
  }
  return (
    <div className="team-page" style={page} data-testid="team-empty">
      {heading}
      <div style={{ flex: 1, display: "flex", flexDirection: "column", alignItems: "center", justifyContent: "center", gap: 8, padding: 24, textAlign: "center" }}>
        <span aria-hidden style={{ ...avatar, background: "var(--matrix-muted)", color: "var(--matrix-muted-fg)" }}><Users size={16} strokeWidth={1.75} /></span>
        <h2 style={{ margin: 0, fontSize: 14, fontWeight: 600 }}>{EMPTY_TITLE}</h2>
        <p style={{ ...muted, margin: 0, maxWidth: 320 }}>{EMPTY_COPY}</p>
        {canInvite ? (
          <div style={{ display: "flex", gap: 8, marginTop: 8 }}>
            <Button size="sm" onClick={onInvite} disabled={!onInvite}><Plus aria-hidden size={14} />Invite people</Button>
            {onCopyInviteLink ? <Button size="sm" variant="secondary" onClick={onCopyInviteLink}>Copy invite link</Button> : null}
          </div>
        ) : (
          <p style={{ ...muted, margin: "8px 0 0" }}>Ask an admin to invite people.</p>
        )}
      </div>
    </div>
  );
}

function TeamStatus({ view, onRetry }: { view: Extract<TeamPageView, { kind: "loading" | "error" }>; onRetry: () => void }) {
  if (view.kind === "loading") {
    return (
      <div className="team-page" style={page} aria-busy="true" data-testid="team-loading">
        <TeamHeader title="Team" />
        {view.showSkeleton ? <div style={{ padding: 24, ...muted }}>Loading your team…</div> : null}
      </div>
    );
  }
  return (
    <div className="team-page" style={page} data-testid="team-error">
      <TeamHeader title="Team" />
      <div role="alert" style={{ display: "flex", alignItems: "center", gap: 12, padding: 24 }}>
        <span style={muted}>Couldn't load your team</span>
        <Button size="sm" variant="secondary" onClick={onRetry}>Retry</Button>
      </div>
    </div>
  );
}

export function TeamPage({ view, onInvite, onCopyInviteLink, onRetry, onLoadMore, onMessage, details, aside, studio = false }: TeamPageProps) {
  switch (view.kind) {
    case "unavailable":
      return null;
    case "loading":
    case "error":
      return <TeamStatus view={view} onRetry={onRetry} />;
    case "empty":
      return <TeamEmptyState studio={studio} organizationName={view.organizationName} canInvite={view.canInvite} {...(onInvite ? { onInvite } : {})} {...(onCopyInviteLink ? { onCopyInviteLink } : {})} />;
    case "roster":
      return <TeamRoster view={view} studio={studio} {...(details ? { details } : {})} {...(onInvite ? { onInvite } : {})} {...(onLoadMore ? { onLoadMore } : {})} {...(onMessage ? { onMessage } : {})} aside={aside} />;
    default: {
      const exhaustive: never = view;
      return exhaustive;
    }
  }
}
