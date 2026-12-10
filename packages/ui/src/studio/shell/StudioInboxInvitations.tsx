import { File, Folder, Inbox as InboxIcon, Mail, MessageSquare, SquareTerminal, type LucideIcon } from "lucide-react";
import { Button } from "../../Button.js";
import { Pill } from "../primitives/Pill.js";
import { EmptyState } from "./EmptyState.js";
import { findStudioInvitation, studioInvitationTitle, type StudioInboxInvitation, type StudioInboxInvitationsView } from "./inbox-invitations.js";
import type { StudioSharedLocator } from "./shared-open.js";

/** Spec 2789 §19 journey 100.7 (Figma `3653:844`, ENG-767): an invitation row, the Inbox's section, and the shared tab's pending card. */

const KINDS: Record<StudioSharedLocator["kind"], { icon: LucideIcon; label: string }> = {
  chat: { icon: MessageSquare, label: "Chat" },
  terminal: { icon: SquareTerminal, label: "Terminal" },
  project: { icon: Folder, label: "Project" },
  folder: { icon: Folder, label: "Folder" },
  file: { icon: File, label: "File" },
};
const ROLES = { viewer: "Viewer", editor: "Editor" } as const;

function subline(item: StudioInboxInvitation): string {
  if (!item.decision) return "The owner's computer is offline. You can answer when it's back.";
  const { label } = KINDS[item.locator.kind];
  return item.preview.ownerName ? `${label} on ${item.preview.ownerName}'s computer` : `${label} on a teammate's computer`;
}

/** One invitation (a `<li>`): Accept, Decline on a named invitation only, nothing while the owner is offline. */
export function StudioInboxInvitationRow({ item, view }: { item: StudioInboxInvitation; view: StudioInboxInvitationsView }) {
  const { icon: Icon } = KINDS[item.locator.kind];
  const title = studioInvitationTitle(item);
  const busy = Boolean(view.pending[item.key]);
  const error = view.errors[item.key];
  const role = item.preview.role ? ROLES[item.preview.role] : null;
  return (
    <li className="st-inbox-item st-inbox-invitation" aria-label={[title, role ?? ""].filter(Boolean).join(", ")} aria-busy={busy || undefined}>
      <span className="st-inbox-item-icon" aria-hidden><Icon strokeWidth={1.75} /></span>
      <div className="st-inbox-item-body">
        <span className="st-inbox-item-title">{title}</span>
        <span className="st-inbox-item-sub">{subline(item)}</span>
        {error ? <span className="st-inbox-item-sub" data-tone="failed" role="alert">{error}</span> : null}
      </div>
      {role ? <Pill tone="info">{role}</Pill> : null}
      {item.decision ? (
        <div className="st-inbox-item-actions">
          {item.decision.kind === "invitation" ? (
            <Button tone="studio" size="sm" variant="outline" disabled={busy} onClick={() => view.decline(item)}>Decline</Button>
          ) : null}
          <Button tone="studio" size="sm" variant="primary" disabled={busy} onClick={() => view.accept(item)}>Accept</Button>
        </div>
      ) : null}
    </li>
  );
}

/** The Inbox's Invitations section: rows, Show more, a quiet load error. Replay-masked by the Inbox card around it. */
export function StudioInboxInvitationsSection({ view }: { view: StudioInboxInvitationsView }) {
  return (
    <section className="st-inbox-section" data-section="invitations" aria-labelledby="st-inbox-invitations">
      <h2 className="st-inbox-section-header" id="st-inbox-invitations">
        <Mail aria-hidden strokeWidth={1.75} />
        <span>Invitations</span>
        <span className="st-inbox-section-count">{view.items.length}</span>
      </h2>
      <ul className="st-inbox-list">
        {view.items.map((item) => <StudioInboxInvitationRow key={item.key} item={item} view={view} />)}
      </ul>
      {view.failed ? <p className="st-inbox-quiet" role="status">Couldn't load invitations. Try again.</p> : null}
      {view.hasMore ? <Button tone="studio" variant="ghost" size="sm" className="st-inbox-more" onClick={view.showMore}>Show more</Button> : null}
    </section>
  );
}

/** The Inbox's Invitations tab: the list (replay-masked), or its empty, loading or error state. */
export function StudioInboxInvitationsPanel({ view }: { view: StudioInboxInvitationsView }) {
  // Owner names and shared item kinds: keep them out of session replay.
  if (view.items.length > 0) return <div className="st-inbox-card ph-no-capture"><StudioInboxInvitationsSection view={view} /></div>;
  if (view.loading) return <p className="st-inbox-quiet" role="status">Loading…</p>;
  if (view.failed) {
    return <EmptyState icon={Mail} title="Couldn't load invitations" description="Check your connection, then try again."
      actions={<Button tone="studio" size="sm" variant="outline" onClick={view.refresh}>Try again</Button>} />;
  }
  return <EmptyState icon={Mail} title="No invitations" description="When a teammate shares something with you, it waits here until you accept." />;
}

/** A shared tab's pending state: the Inbox row for its locator when the host's source lists it, else the generic copy. */
export function StudioSharedInvitation({ view, locator }: { view: StudioInboxInvitationsView | null; locator: StudioSharedLocator }) {
  const item = view ? findStudioInvitation(view.items, locator) : null;
  if (!view || !item) return <EmptyState icon={InboxIcon} title="Waiting for you to accept" description="Accept the invitation in your Inbox to open this shared item." />;
  return <ul className="st-inbox-list st-shared-invitation ph-no-capture" aria-label="Invitation"><StudioInboxInvitationRow item={item} view={view} /></ul>;
}
