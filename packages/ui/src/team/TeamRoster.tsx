import { useState, type CSSProperties, type ReactNode } from "react";
import { ArrowLeft, ExternalLink, Plus, Sparkles } from "lucide-react";
import type { TeamMember } from "@matrix-os/contracts";
import { Button } from "../Button.js";
import { MachineChip, type MachineChipProps } from "../studio/primitives/MachineChip.js";
import { Pill } from "../studio/primitives/Pill.js";
import { PageTabs } from "../studio/primitives/PageTab.js";
import { Status, type StatusProps } from "../studio/primitives/Status.js";
import { VirtualList } from "../studio/primitives/VirtualList.js";
import { memberDisplayName, memberInitials, roleLabel, type TeamPageView } from "./team-roster-model.js";

type Service = "Linear" | "GitHub" | "GitLab" | "Jira" | "Gmail" | "Slack" | "Stripe" | "Google Drive";
interface PersonDetails { avatarColor?: "purple" | "teal" | "rust"; title: string; capabilities: readonly string[]; activity: string }
interface EmployeeCard {
  id: string;
  name: string;
  title: string;
  status: StatusProps["status"];
  computer: MachineChipProps;
  services: readonly Service[];
  activity: string;
  onOpenProfile?: () => void;
}

/** Supplementary roster data and actions supplied by the owning view. */
export interface TeamRosterDetails {
  people?: Readonly<Record<string, PersonDetails>>;
  employees?: readonly EmployeeCard[];
  tickets?: { sources: readonly Service[]; open: number; onRabbits: number; content: ReactNode };
  onTeleport?: (id: string) => void;
  onHire?: () => void;
  onBack?: () => void;
}

type View = Extract<TeamPageView, { kind: "roster" }>;
interface RosterProps {
  view: View;
  studio?: boolean;
  details?: TeamRosterDetails;
  onInvite?: () => void;
  onLoadMore?: () => void;
  onMessage?: (member: TeamMember) => void;
  aside?: ReactNode;
}

export function ServiceMark({ name }: { name: Service }) {
  return <span className="team-service-mark" data-service={name} role="img" aria-label={name} title={name} />;
}

function avatarColor(actorId: string): string {
  let hash = 0;
  for (const letter of actorId) hash = (Math.imul(hash, 31) + letter.charCodeAt(0)) >>> 0;
  return ["purple", "teal", "rust"][hash % 3]!;
}

function People({ view, details, onMessage, onLoadMore, studio }: RosterProps) {
  const tone = studio ? { tone: "studio" as const } : {};
  return <section className="team-column" aria-label="People">
    <h2>People</h2>
    <VirtualList role="list" label="People" focusable rowHeight={100} count={view.people.length}
      renderRow={(index, style: CSSProperties) => {
        const member = view.people[index]!;
        const profile = details?.people?.[member.actorId];
        return <div key={member.actorId} role="listitem" aria-posinset={index + 1} aria-setsize={view.hasMore ? -1 : view.people.length}
          className="team-roster-card" style={{ ...style, height: 90 }} data-testid="team-member">
          <span className="team-avatar" data-color={profile?.avatarColor ?? avatarColor(member.actorId)} aria-hidden>{memberInitials(member.displayName).slice(0, 1)}</span>
          <div className="team-card-body">
            <div className="team-card-title"><strong title={memberDisplayName(member)}>{memberDisplayName(member)}</strong><small>{profile?.title ?? roleLabel(member.role)}</small></div>
            {profile?.capabilities.length ? <div className="team-chip-row">{profile.capabilities.map(label => <span className="team-capability" key={label}>{label}</span>)}</div> : null}
            {profile?.activity || member.emailAddress ? <p>{profile?.activity || member.emailAddress}</p> : null}
          </div>
          {onMessage && <Button {...tone} size="sm" variant="ghost" onClick={() => onMessage(member)}>Message</Button>}
        </div>;
      }} />
    {view.hasMore && onLoadMore && <Button {...tone} size="sm" variant="ghost" onClick={onLoadMore}>Show more people</Button>}
  </section>;
}

function Employees({ employees, onTeleport, studio }: Pick<TeamRosterDetails, "onTeleport"> & { employees: readonly EmployeeCard[]; studio: boolean }) {
  const tone = studio ? { tone: "studio" as const } : {};
  return <section className="team-column" aria-label="Rabbits">
    <h2>Rabbits</h2>
    <ul className="team-employees" aria-label="Rabbits">{employees.map(employee => (
      <li className="team-roster-card" key={employee.id}>
        <span className="team-avatar team-employee-avatar" aria-hidden>{memberInitials(employee.name).slice(0, 1)}</span>
        <div className="team-card-body">
          <div className="team-card-title">
            {employee.onOpenProfile
              ? <Button {...tone} variant="ghost" size="sm" className="team-employee-profile-link" onClick={employee.onOpenProfile}>{employee.name}</Button>
              : <strong>{employee.name}</strong>}
            <small>{employee.title}</small><Status status={employee.status} /><Pill>Employee</Pill>
          </div>
          <div className="team-chip-row"><MachineChip {...employee.computer} />{employee.services.map(name => <ServiceMark key={name} name={name} />)}</div>
          <p>{employee.activity}</p>
        </div>
        {onTeleport && <Button {...tone} size="sm" variant="outline" onClick={() => onTeleport(employee.id)}><ExternalLink size={12} aria-hidden />Teleport</Button>}
      </li>
    ))}</ul>
  </section>;
}

export function TeamRoster(props: RosterProps) {
  const { view, details, onInvite, aside } = props;
  const tone = props.studio ? { tone: "studio" as const } : {};
  const [selected, setSelected] = useState("everyone");
  const employees = details?.employees;
  const tickets = details?.tickets;
  const hasEmployees = employees !== undefined || Boolean(aside);
  const items = [{ id: "everyone", label: "Everyone" }, { id: "people", label: "People" }];
  if (hasEmployees) items.push({ id: "rabbits", label: aside ? "Employees" : "Rabbits" });
  if (tickets) items.push({ id: "tickets", label: "Tickets" });
  const tab = items.some(item => item.id === selected) ? selected : "everyone";
  const subtitle = employees ? `${view.subtitle} · ${employees.length} ${employees.length === 1 ? "rabbit" : "rabbits"}` : view.subtitle;
  return <div className="team-page team-roster" data-testid="team-roster">
    <header className="team-roster-header">
      {details?.onBack && <Button {...tone} size="sm" variant="ghost" onClick={details.onBack}><ArrowLeft size={12} aria-hidden />Back to app</Button>}
      <h1>Team</h1><span className="team-subtitle">{subtitle}</span>
      <div className="team-roster-actions">
        {view.canInvite && onInvite && <Button {...tone} size="md" variant="outline" onClick={onInvite}><Plus size={14} aria-hidden />Invite person</Button>}
        {details?.onHire && <Button {...tone} size="md" onClick={details.onHire}><Sparkles size={14} aria-hidden />Hire rabbit</Button>}
      </div>
    </header>
    {(hasEmployees || tickets) && <div className="team-roster-tools">
      <PageTabs label="Team roster" items={items} value={tab} onChange={setSelected} />
      {tickets && <div className="team-ticket-sources">Tickets from {tickets.sources.map(name => <span key={name}><ServiceMark name={name} />{name}</span>)} · {tickets.open} open, {tickets.onRabbits} on rabbits</div>}
    </div>}
    {view.stale && <div className="team-roster-stale" role="status">Last updated {formatObservedAt(view.stale.observedAt)} · may be out of date</div>}
    <div className="team-roster-columns" data-split={tab === "everyone" && hasEmployees}>
      {(tab === "everyone" || tab === "people") && <People {...props} />}
      {(tab === "everyone" || tab === "rabbits") && (employees ? <Employees studio={Boolean(props.studio)} employees={employees} {...(details?.onTeleport ? { onTeleport: details.onTeleport } : {})} /> : aside)}
      {tab === "tickets" && tickets?.content}
    </div>
  </div>;
}

function formatObservedAt(observedAt: string): string {
  const date = new Date(observedAt);
  return Number.isNaN(date.getTime()) ? "unknown" : date.toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" });
}
