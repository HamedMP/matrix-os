import { useState, type CSSProperties, type ReactNode } from "react";
import type { TeamMember } from "@matrix-os/contracts";
import { Button } from "../Button.js";
import { DestructiveConfirmDialog } from "../DestructiveConfirmDialog.js";
import { memberInitials, roleLabel, type TeamPageView } from "./team-roster-model.js";

/** Frame 15.1 (3081:30306) people column and L6.2 (3185:127144) empty state. */

const page: CSSProperties = { display: "flex", flexDirection: "column", height: "100%", minHeight: 0, color: "var(--matrix-fg)", fontFamily: "var(--matrix-font-sans)" };
const header: CSSProperties = { display: "flex", alignItems: "center", justifyContent: "space-between", gap: 16, padding: "20px 24px 12px", borderBottom: "1px solid var(--matrix-border)" };
const muted: CSSProperties = { color: "var(--matrix-muted-fg)", fontSize: 13 };
const card: CSSProperties = { display: "flex", alignItems: "flex-start", gap: 12, padding: "14px 16px", border: "1px solid var(--matrix-border)", borderRadius: "var(--matrix-radius-md)", background: "var(--matrix-card, transparent)" };
const avatar: CSSProperties = { display: "flex", alignItems: "center", justifyContent: "center", width: 36, height: 36, flexShrink: 0, borderRadius: "999px", background: "var(--matrix-accent, var(--matrix-muted))", color: "var(--matrix-accent-fg, var(--matrix-fg))", fontSize: 13, fontWeight: 600 };

export interface TeamPageProps {
  view: TeamPageView;
  onInvite?: () => void;
  onCopyInviteLink?: () => void;
  onRetry: () => void;
  onLoadMore?: () => void;
  onMessage?: (member: TeamMember) => void;
  onRemove?: (member: TeamMember) => Promise<void>;
  /** Slot for later layers (Tickets tab, rabbits column with the "Employee" badge). */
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

function StaleLine({ observedAt }: { observedAt: string }) {
  return (
    <div role="status" style={{ ...muted, padding: "8px 24px", borderBottom: "1px solid var(--matrix-border)" }}>
      Last updated {formatObservedAt(observedAt)} · may be out of date
    </div>
  );
}

export function TeamEmptyState({ organizationName, canInvite, stale = null, onInvite, onCopyInviteLink }: {
  organizationName: string;
  canInvite: boolean;
  stale?: { observedAt: string } | null;
  onInvite?: () => void;
  onCopyInviteLink?: () => void;
}) {
  return (
    <div style={page} data-testid="team-empty">
      <TeamHeader title="Team" subtitle={organizationName} />
      {stale ? <StaleLine observedAt={stale.observedAt} /> : null}
      <div style={{ flex: 1, display: "flex", flexDirection: "column", alignItems: "center", justifyContent: "center", gap: 8, padding: 24, textAlign: "center" }}>
        <span aria-hidden style={{ ...avatar, background: "var(--matrix-muted)", color: "var(--matrix-muted-fg)" }}>⌂</span>
        <h2 style={{ margin: 0, fontSize: 14, fontWeight: 600 }}>Invite your team</h2>
        <p style={{ ...muted, margin: 0, maxWidth: 320 }}>
          People and rabbits share boards and computers. You choose what each person can see.
        </p>
        {canInvite ? (
          <div style={{ display: "flex", gap: 8, marginTop: 8 }}>
            <Button size="sm" onClick={onInvite} disabled={!onInvite}>Invite people</Button>
            {onCopyInviteLink ? <Button size="sm" variant="secondary" onClick={onCopyInviteLink}>Copy invite link</Button> : null}
          </div>
        ) : (
          <p style={{ ...muted, margin: "8px 0 0" }}>Ask an admin to invite people.</p>
        )}
      </div>
    </div>
  );
}

function MemberCard({ member, onMessage, onRemove }: {
  member: TeamMember;
  onMessage?: TeamPageProps["onMessage"];
  onRemove?: TeamPageProps["onRemove"];
}) {
  const [removing, setRemoving] = useState(false);
  const [failed, setFailed] = useState(false);
  const [confirmMembershipId, setConfirmMembershipId] = useState<string | null>(null);
  const flaggedMembershipId = member.joinedAfterInviteRevoked?.membershipId;
  const confirming = confirmMembershipId !== null && confirmMembershipId === flaggedMembershipId;
  const remove = async () => {
    if (!onRemove || !confirming || removing) return;
    setRemoving(true);
    setFailed(false);
    try {
      await onRemove(member);
      setConfirmMembershipId(null);
    } catch (error: unknown) {
      console.warn("[team] member removal failed", error instanceof Error ? error.name : "UnknownError");
      setFailed(true);
    } finally {
      setRemoving(false);
    }
  };
  return (
    <li style={card} data-testid="team-member">
      <span aria-hidden style={avatar}>{memberInitials(member.displayName)}</span>
      <div style={{ flex: 1, minWidth: 0 }}>
        <div style={{ display: "flex", alignItems: "baseline", gap: 8 }}>
          <span style={{ fontSize: 14, fontWeight: 500 }}>{memberDisplayName(member)}</span>
          <span style={muted}>{roleLabel(member.role)}</span>
        </div>
        {member.emailAddress ? <div style={{ ...muted, marginTop: 4, overflow: "hidden", textOverflow: "ellipsis" }}>{member.emailAddress}</div> : null}
        {member.joinedAfterInviteRevoked ? <div style={{ ...muted, marginTop: 4 }}>{member.joinedAfterInviteRevoked.label}</div> : null}
      </div>
      {flaggedMembershipId && onRemove ? (
        <>
          <Button size="sm" variant="secondary" disabled={removing} aria-label={`Remove ${member.displayName}`}
            onClick={() => { setFailed(false); setConfirmMembershipId(flaggedMembershipId); }}>Remove</Button>
          <DestructiveConfirmDialog open={confirming} title={`Remove ${member.displayName}?`}
            body="They will lose access to this organization." confirmLabel="Remove member" busy={removing}
            error={failed ? "Couldn't remove this member" : null} onCancel={() => setConfirmMembershipId(null)}
            onConfirm={() => { void remove(); }} />
        </>
      ) : null}
      {onMessage ? <Button size="sm" variant="ghost" onClick={() => onMessage(member)}>Message</Button> : null}
    </li>
  );
}

function formatObservedAt(observedAt: string): string {
  const date = new Date(observedAt);
  return Number.isNaN(date.getTime()) ? "unknown" : date.toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" });
}

function TeamRoster({ view, onInvite, onLoadMore, onMessage, onRemove, aside }: Omit<TeamPageProps, "view" | "onRetry" | "onCopyInviteLink"> & { view: Extract<TeamPageView, { kind: "roster" }> }) {
  const inviteAction = view.canInvite && onInvite ? <Button size="sm" variant="secondary" onClick={onInvite}>+ Invite person</Button> : null;
  return (
    <div style={page} data-testid="team-roster">
      <TeamHeader title="Team" subtitle={view.subtitle} actions={inviteAction} />
      {view.stale ? <StaleLine observedAt={view.stale.observedAt} /> : null}
      <div style={{ flex: 1, minHeight: 0, overflow: "auto", padding: 24, display: "grid", gap: 24, gridTemplateColumns: aside ? "1fr 1fr" : "1fr" }}>
        <section aria-labelledby="team-people-heading">
          <h2 id="team-people-heading" style={{ margin: "0 0 12px", fontSize: 14, fontWeight: 500 }}>People</h2>
          <ul style={{ listStyle: "none", margin: 0, padding: 0, display: "grid", gap: 10 }}>
            {view.people.map((member) => <MemberCard key={member.actorId} member={member} onMessage={onMessage} onRemove={view.canInvite ? onRemove : undefined} />)}
          </ul>
          {view.hasMore && onLoadMore ? (
            <div style={{ marginTop: 12 }}><Button size="sm" variant="ghost" onClick={onLoadMore}>Show more people</Button></div>
          ) : null}
        </section>
        {aside}
      </div>
    </div>
  );
}

function TeamStatus({ view, onRetry }: { view: Extract<TeamPageView, { kind: "loading" | "error" }>; onRetry: () => void }) {
  if (view.kind === "loading") {
    return (
      <div style={page} aria-busy="true" data-testid="team-loading">
        <TeamHeader title="Team" />
        {view.showSkeleton ? <div style={{ padding: 24, ...muted }}>Loading your team…</div> : null}
      </div>
    );
  }
  return (
    <div style={page} data-testid="team-error">
      <TeamHeader title="Team" />
      <div role="alert" style={{ display: "flex", alignItems: "center", gap: 12, padding: 24 }}>
        <span style={muted}>Couldn't load your team</span>
        <Button size="sm" variant="secondary" onClick={onRetry}>Retry</Button>
      </div>
    </div>
  );
}

export function TeamPage({ view, onInvite, onCopyInviteLink, onRetry, onLoadMore, onMessage, onRemove, aside }: TeamPageProps) {
  switch (view.kind) {
    case "unavailable":
      return null;
    case "loading":
    case "error":
      return <TeamStatus view={view} onRetry={onRetry} />;
    case "empty":
      return <TeamEmptyState organizationName={view.organizationName} canInvite={view.canInvite} stale={view.stale} {...(onInvite ? { onInvite } : {})} {...(onCopyInviteLink ? { onCopyInviteLink } : {})} />;
    case "roster":
      return <TeamRoster view={view} {...(onInvite ? { onInvite } : {})} {...(onLoadMore ? { onLoadMore } : {})} onMessage={onMessage} onRemove={onRemove} aside={aside} />;
    default: {
      const exhaustive: never = view;
      return exhaustive;
    }
  }
}
