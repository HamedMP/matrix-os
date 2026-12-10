import { useId, useRef, useState } from "react";
import { ChevronDown } from "lucide-react";
import { Button } from "../Button.js";
import { Dialog } from "../Dialog.js";
import { Menu } from "../studio/shell/Menu.js";
import "./team-share-people.css";

type RecipientRole = "viewer" | "editor";
type PeopleScope = { id: string; organizationId: string; revision: string; name: string };
const roleLabel = { viewer: "Viewer", editor: "Editor", owner: "Owner" } as const;

export interface TeamSharePeopleRow {
  id: string;
  revision: string;
  name: string;
  role: RecipientRole | "owner";
  state: "active" | "pending";
  detail?: string;
  canResend?: boolean;
  /** Other effective access the authoritative owner projection verified. */
  remainingRole?: RecipientRole;
}

const activityLabel = {
  shared: "started sharing",
  invited: "invited someone",
  accepted: "accepted an invitation",
  changed_role: "changed a role",
  removed_access: "removed access",
  stopped: "stopped sharing",
  opened: "opened the shared item",
  took_control: "took terminal control",
  handed_back: "handed terminal control back",
} as const;

export interface TeamShareActivity {
  id: string;
  at: string;
  actor: string;
  action: keyof typeof activityLabel;
}

type EntryChange = { entryId: string; expectedEntryRevision: string } & (
  { type: "remove" | "cancel_invite" | "resend" } | { type: "change_role"; role: RecipientRole }
);
export type TeamSharePeopleAction = { scopeId: string; expectedScopeRevision: string } & ({ type: "stop" } | EntryChange);

export interface TeamSharePeopleProps {
  scope: PeopleScope;
  canManage: boolean;
  /** True when the current owner scope supports a verified Stop operation. */
  canStop?: boolean;
  rows: readonly TeamSharePeopleRow[];
  activity: readonly TeamShareActivity[];
  linkState?: "on" | "off";
  /** Use the owner adapter for this scope. Resolve only after the operation is committed. */
  onAction(action: TeamSharePeopleAction): Promise<void>;
}

type Intent = { type: "stop" | "remove" | "cancel_invite"; scopeRevision: string; row?: TeamSharePeopleRow };

export function TeamSharePeople(props: TeamSharePeopleProps) {
  const { scope } = props;
  return <PeoplePanel key={JSON.stringify([scope.organizationId, scope.id])} {...props} />;
}

function PeoplePanel({ scope, canManage, canStop = false, rows, activity, linkState, onAction }: TeamSharePeopleProps) {
  const heading = useId();
  const lock = useRef(false);
  const [status, setStatus] = useState<"idle" | "pending" | "done" | "error">("idle");
  const [intent, setIntent] = useState<Intent | null>(null);
  const busy = status === "pending";
  const selectedRow = intent?.row;
  const currentIntent = canManage && intent?.scopeRevision === scope.revision
    && (intent.type !== "stop" || canStop) && (!selectedRow || rows.some((row) => row.id === selectedRow.id && row.revision === selectedRow.revision)) ? intent : null;

  const apply = async (action: { type: "stop" } | EntryChange) => {
    if (!canManage || lock.current || (action.type === "stop" && !canStop)) return;
    lock.current = true;
    setStatus("pending");
    try {
      await onAction({ ...action, scopeId: scope.id, expectedScopeRevision: scope.revision });
      setIntent(null);
      setStatus("done");
    } catch (error: unknown) {
      console.warn("[team] could not update sharing", error instanceof Error ? error.name : "UnknownError");
      setStatus("error");
    } finally { lock.current = false; }
  };

  const review = (type: Intent["type"], row?: TeamSharePeopleRow) => {
    setStatus("idle");
    setIntent({ type, scopeRevision: scope.revision, ...(row ? { row } : {}) });
  };

  return <div className="team-share-people ph-no-capture">
    <div className="team-share-people-main">
      <section className="team-share-people-card" aria-labelledby={heading}>
        <header><h2 id={heading}>People with access <span>{rows.filter((row) => row.state === "active").length}</span></h2>
          {linkState ? <span>Link sharing: {linkState === "off" ? "Off" : "On"}</span> : null}
        </header>
        <ul>
          {rows.map((row) => <PeopleRow key={row.id} row={row} canManage={canManage} busy={busy}
            onApply={(action) => void apply(action)} onReview={(action) => review(action, row)} />)}
        </ul>
      </section>
      {canManage && canStop ? <StopSharingCard name={scope.name} busy={busy} onStop={() => review("stop")} /> : null}
      {status === "done" ? <p role="status">Access updated.</p> : null}
      {status === "error" && !currentIntent ? <p role="alert">Couldn’t update access. Try again.</p> : null}
    </div>
    <ShareActivity activity={activity} />
    {currentIntent ? <ConfirmAccess intent={currentIntent} name={scope.name} busy={busy} failed={status === "error"}
      onClose={() => { if (!lock.current) setIntent(null); }} onConfirm={(action) => void apply(action)} /> : null}
  </div>;
}

function PeopleRow({ row, canManage, busy, onApply, onReview }: {
  row: TeamSharePeopleRow; canManage: boolean; busy: boolean;
  onApply(action: EntryChange): void; onReview(type: "remove" | "cancel_invite"): void;
}) {
  const revision = { entryId: row.id, expectedEntryRevision: row.revision };
  const pending = row.state === "pending";
  return <li className="team-share-person">
    <span className="team-share-person-avatar" aria-hidden>{row.name.trim().charAt(0).toUpperCase()}</span>
    <div><strong>{row.name}</strong><p>{row.detail ?? (pending ? "Invitation pending" : roleLabel[row.role])}</p></div>
    {!canManage || row.role === "owner" ? <span>{roleLabel[row.role]}</span> : pending ? <div className="team-share-person-actions">
      {row.canResend ? <Button tone="studio" variant="ghost" size="sm" disabled={busy}
        onClick={() => onApply({ type: "resend", ...revision })}>Resend</Button> : null}
      <Button tone="studio" variant="ghost" size="sm" disabled={busy} onClick={() => onReview("cancel_invite")}>Cancel invitation</Button>
    </div> : <Menu label={`Access for ${row.name}`} align="end"
      trigger={<Button tone="studio" variant="outline" size="sm" disabled={busy} aria-label={`Access for ${row.name}`}>
        {roleLabel[row.role]} <ChevronDown aria-hidden size={12} />
      </Button>}
      sections={[{ id: "role", label: "Role", radio: true, items: (["editor", "viewer"] as const).map((role) => ({
        id: role, label: roleLabel[role], checked: role === row.role,
        subtitle: role === "editor" ? "Can make changes where editing is allowed." : "Can view shared items.",
        onSelect: () => { if (role !== row.role) onApply({ type: "change_role", role, ...revision }); },
      })) }, { id: "remove", items: [{ id: "remove", label: "Remove access", subtitle: "Remove this source of access.", destructive: true, onSelect: () => onReview("remove") }] }]} />}
  </li>;
}

function StopSharingCard({ name, busy, onStop }: { name: string; busy: boolean; onStop(): void }) {
  return <section className="team-share-people-card team-share-stop">
    <div><h2>Stop sharing {name}</h2><p>You keep the original item. Other people lose access.</p></div>
    <Button tone="studio" size="sm" variant="outline" onClick={onStop} disabled={busy}>Stop sharing</Button>
  </section>;
}

function ShareActivity({ activity }: { activity: readonly TeamShareActivity[] }) {
  return <section className="team-share-people-card team-share-activity" aria-label="Security activity">
    <header><h2>Security activity</h2><span>No content is kept</span></header>
    {activity.length === 0 ? <p>No sharing activity yet.</p> : <ul>{activity.map((event) => <li key={event.id}>
      <time dateTime={event.at}>{new Date(event.at).toLocaleTimeString(undefined, { hour: "numeric", minute: "2-digit" })}</time>
      <span>{event.actor} {activityLabel[event.action]}</span>
    </li>)}</ul>}
  </section>;
}

function ConfirmAccess({ intent, name, busy, failed, onClose, onConfirm }: {
  intent: Intent; name: string; busy: boolean; failed: boolean; onClose(): void;
  onConfirm(action: { type: "stop" } | EntryChange): void;
}) {
  const row = intent.row;
  const cancelling = intent.type === "cancel_invite";
  const label = intent.type === "stop" ? "Stop sharing" : cancelling ? "Cancel invitation" : "Remove access";
  const title = row ? cancelling ? `Cancel ${row.name}’s invitation?` : `Remove ${row.name}’s access to ${name}?` : `Stop sharing ${name}?`;
  const summary = row?.remainingRole ? `${row.name} will still have ${roleLabel[row.remainingRole]} access through another grant.`
    : cancelling ? "The recipient won’t be able to accept this invitation."
    : "People who lose access are disconnected. The original item stays on your computer.";
  return <Dialog open tone="studio" className="team-share-confirm" aria-label={title} onClose={onClose}>
    <h2>{title}</h2><p>{summary}</p>
    {!cancelling ? <p>This does not recall anything already copied.</p> : null}
    {failed ? <p role="alert">Couldn’t update access. Try again.</p> : null}
    <footer>
      <Button tone="studio" variant="outline" size="sm" disabled={busy} onClick={onClose}>Back</Button>
      <Button tone="studio" variant="destructive" size="sm" disabled={busy} onClick={() => {
        if (intent.type === "stop") onConfirm({ type: "stop" });
        else if (row) onConfirm({ type: intent.type, entryId: row.id, expectedEntryRevision: row.revision });
      }}>{busy ? "Updating…" : label}</Button>
    </footer>
  </Dialog>;
}
