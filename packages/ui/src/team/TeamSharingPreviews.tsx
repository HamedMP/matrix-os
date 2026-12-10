import { useState, type ReactNode } from "react";
import { Folder, SquareTerminal, Users, type LucideIcon } from "lucide-react";
import { StudioSharedOffline } from "../studio/shell/StudioSharedOffline.js";
import { TeamSharePeople, type TeamShareActivity, type TeamSharePeopleAction, type TeamSharePeopleRow } from "./TeamSharePeople.js";
import "./team-sharing-previews.css";

const scope = { id: "sample-folder", organizationId: "org_example", revision: "1", name: "Web" };
const lastSeen = "2026-12-10T18:41:00Z";
const people: readonly TeamSharePeopleRow[] = [
  { id: "owner", revision: "1", name: "Riley Hart", role: "owner", state: "active", detail: "You · Studio VM" },
  { id: "member-1", revision: "1", name: "Morgan Bell", role: "editor", state: "active", detail: "Named invitation", remainingRole: "viewer" },
  { id: "member-2", revision: "1", name: "Jordan Lee", role: "viewer", state: "active", detail: "Organization grant" },
  { id: "invite", revision: "1", name: "Jules Flores", role: "viewer", state: "pending", canResend: true },
];
const activity: readonly TeamShareActivity[] = [
  { id: "one", at: lastSeen, actor: "Morgan Bell", action: "opened" },
  { id: "two", at: "2026-12-10T18:20:00Z", actor: "Morgan Bell", action: "accepted" },
  { id: "three", at: "2026-12-10T17:10:00Z", actor: "Riley Hart", action: "invited" },
  { id: "four", at: "2026-12-10T16:55:00Z", actor: "Riley Hart", action: "shared" },
];

function PreviewHeading({ title, detail, icon: Icon = Folder, children }: { title: string; detail: string; icon?: LucideIcon; children?: ReactNode }) {
  return <header className="team-sharing-preview-heading">
    <div><Icon aria-hidden size={18} /><h1>{title}</h1><span>{detail}</span></div>
    <small>Sample data · preview</small>
    {children}
  </header>;
}

export function TeamSharePeoplePreview() {
  const [rows, setRows] = useState(people);
  const [stopped, setStopped] = useState(false);
  const [activityRows, setActivity] = useState(activity);
  const update = async (action: TeamSharePeopleAction) => {
    if (action.type === "stop") setStopped(true);
    else if (action.type === "change_role") setRows((current) => current.map((row) => row.id === action.entryId ? { ...row, role: action.role } : row));
    else if (action.type !== "resend") setRows((current) => current.filter((row) => row.id !== action.entryId));
    const event = action.type === "stop" ? "stopped" : action.type === "change_role" ? "changed_role"
      : action.type === "resend" ? "invited" : "removed_access";
    setActivity((current) => [{ id: String(current.length), at: new Date().toISOString(), actor: "Riley Hart", action: event }, ...current]);
  };
  return <article className="team-sharing-preview">
    <PreviewHeading title="Web" detail="Folder · Example Studio"><span className="team-sharing-preview-tab"><Users aria-hidden size={14} />People</span></PreviewHeading>
    {stopped ? <p role="status">Sharing stopped. Web is still on your computer.</p> :
      <TeamSharePeople scope={scope} canManage canStop rows={rows} activity={activityRows} linkState="off" onAction={update} />}
  </article>;
}

const offlineItems = [
  { scopeId: "sample-folder", title: "Web", kind: "folder", role: "editor" },
  { scopeId: "sample-terminal", title: "api-server", kind: "terminal", role: "viewer" },
  { scopeId: "sample-chat", title: "Pricing ideas", kind: "chat", role: "viewer" },
] as const;

export function TeamShareOfflinePreview() {
  const [status, setStatus] = useState("");
  return <article className="team-sharing-preview">
    <PreviewHeading title="api-server" detail="Shared terminal · Riley Hart" icon={SquareTerminal} />
    <StudioSharedOffline ownerName="Riley Hart" computerName="Studio VM" lastSeen={lastSeen} role="viewer" items={offlineItems}
      onRetry={() => setStatus("Studio VM is still offline.")} onMessageOwner={() => setStatus("Messaging is disabled in this preview.")} />
    {status ? <p className="team-sharing-preview-status" role="status">{status}</p> : null}
  </article>;
}

