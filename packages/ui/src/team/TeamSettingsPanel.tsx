import { useEffect, useState } from "react";
import { Button } from "../Button.js";
import { InviteList } from "./InviteList.js";
import { InvitePeopleDialog } from "./InvitePeopleDialog.js";
import type { InviteAction, InviteListEntry } from "./invite-model.js";
import type { ReactNode } from "react";
import type { TeamClient } from "./team-client.js";
import { TeamView } from "./TeamView.js";
import { useTeamInvites } from "./useTeamInvites.js";
import type { OrgMembershipEventSource } from "./useTeamRoster.js";

/**
 * Settings › Organization team block (spec 2789 A1–A2): the roster, the
 * Invites list for admins (L8.2) and the Invite people dialog (L8.1).
 * The same component mounts in Web Desktop, Web Canvas and Electron Desktop.
 */
export function TeamSettingsPanel({ client, organizationId, organizationName, events, linksEnabled, fdeEnabled = false, studio = false, employeePanel, onCopy }: {
  client: TeamClient;
  organizationId: string;
  organizationName: string;
  events?: OrgMembershipEventSource;
  linksEnabled: boolean;
  studio?: boolean;
  employeePanel?: ReactNode;
  fdeEnabled?: boolean;
  onCopy?(text: string): void;
}) {
  const invites = useTeamInvites({ client, organizationId });
  const [dialogOpen, setDialogOpen] = useState(false);
  const [now, setNow] = useState(() => Date.now());
  const canInvite = invites.load === "ready";

  useEffect(() => {
    if (studio) return;
    const timer = setInterval(() => setNow(Date.now()), 30_000);
    return () => clearInterval(timer);
  }, [studio]);

  const onAction = (action: InviteAction, entry: InviteListEntry) => {
    const id = entry.invite.inviteId;
    if (action === "revoke") void invites.revoke(id);
    else if (action === "undo") void invites.undo(id);
    else if (action === "resend") void invites.resend(id);
    else if (action === "copy" && entry.copyUrl) onCopy?.(entry.copyUrl);
    else if (action === "review") invites.reload();
  };

  return (
    <div className={studio ? "team-studio-panel" : undefined}>
      <div className="team-panel-roster">
        <TeamView employeePanel={employeePanel} studio={studio} client={client} organizationId={organizationId} {...(events ? { events } : {})} {...(canInvite ? { onInvite: () => setDialogOpen(true) } : {})} {...(canInvite && linksEnabled ? { onCopyInviteLink: () => setDialogOpen(true) } : {})} />
      </div>
      {invites.error ? (
        <div role="alert" style={{ display: "flex", alignItems: "center", gap: 8, marginTop: 12, fontSize: 13 }}>
          <span>{invites.error}</span>
          <Button size="sm" variant="ghost" onClick={invites.dismissError}>Dismiss</Button>
        </div>
      ) : null}
      {invites.load === "failed" ? (
        <div role="alert" style={{ display: "flex", alignItems: "center", gap: 8, marginTop: 12, fontSize: 13 }}>
          <span>Couldn't load invites</span>
          <Button size="sm" variant="secondary" onClick={invites.reload}>Retry</Button>
        </div>
      ) : null}
      {canInvite && !studio ? <InviteList entries={invites.entries} groups={invites.groups} now={now} onAction={onAction} /> : null}
      {canInvite ? (
        <InvitePeopleDialog
          open={dialogOpen}
          organizationName={organizationName}
          groups={invites.groups}
          linksEnabled={linksEnabled}
          fdeEnabled={fdeEnabled}
          onClose={() => setDialogOpen(false)}
          onSend={invites.send}
          onCreateLink={invites.createLink}
          {...(onCopy ? { onCopy } : {})}
        />
      ) : null}
    </div>
  );
}
