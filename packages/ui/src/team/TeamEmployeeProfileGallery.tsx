import { useState, type ReactNode } from "react";
import { ArrowLeft, ExternalLink, MessageSquare, Plus } from "lucide-react";
import { Button } from "../Button.js";
import { MachineChip } from "../studio/primitives/MachineChip.js";
import { PageTabs } from "../studio/primitives/PageTab.js";
import { Pill } from "../studio/primitives/Pill.js";
import { Status, type StatusProps } from "../studio/primitives/Status.js";
import { TeamEmployeeDesktopGallery } from "./TeamEmployeeDesktopGallery.js";
import { ServiceMark } from "./TeamRoster.js";
import "./team-employee-profile-gallery.css";

const inbox = [
  { from: "Customer · Ines", subject: "Can’t sign in after update" },
  { from: "Linear", subject: "6 new issues in ENG triage" },
  { from: "Yuhan", subject: "Please check the soak test logs" },
] as const;
const tasks: readonly { key: string; title: string; status: StatusProps["status"] }[] = [
  { key: "ENG-751", title: "Reply to sign-in reports with workaround", status: "working" },
  { key: "ENG-748", title: "Label and route new issues", status: "done" },
  { key: "ENG-740", title: "Draft FAQ for 0.1.34", status: "idle" },
];
const activity = [
  { time: "09:40", text: "Replied to 4 customer emails" },
  { time: "09:12", text: "Triaged 6 issues, assigned 2 to Rex" },
  { time: "Yesterday", text: "Posted weekly support digest to #support" },
] as const;
const integrations = [
  { name: "Gmail", detail: "Gmail (own address)" },
  { name: "Slack", detail: "Slack (@nova)" },
  { name: "Linear", detail: "Linear" },
] as const;

function ProfileCard({ title, children }: { title: string; children: ReactNode }) {
  return <section className="team-employee-preview-card"><h2>{title}</h2>{children}</section>;
}

/** Local development gallery for Figma 15.2 (3081:30765). */
export function TeamEmployeeProfileGallery({ onBack, bundledIconForPath }: {
  onBack: () => void;
  bundledIconForPath?: (path: string) => string | undefined;
}) {
  const [section, setSection] = useState("overview");
  const [destination, setDestination] = useState<"teleport" | "Message Nova" | "Assign task to Nova" | "Connect GitHub" | null>(null);
  const teleport = () => setDestination("teleport");
  if (destination === "teleport") return <TeamEmployeeDesktopGallery bundledIconForPath={bundledIconForPath} onLeave={() => setDestination(null)} />;
  if (destination) return <section className="team-gallery-destination">
    <h2>{destination}</h2><Button tone="studio" variant="outline" onClick={() => setDestination(null)}>Back to profile</Button>
  </section>;

  const sections = [
    { id: "computer", label: "Computer", card: <ProfileCard title="Computer">
      <div className="team-employee-preview-screen" aria-hidden><span /><span /></div>
      <div className="team-employee-preview-computer">
        <MachineChip name="Nova’s computer" kind="owned" connection="connected" />
        <span>cpx22 · eu-central · 3 apps open</span>
        <Button tone="studio" size="sm" variant="outline" onClick={teleport}>Teleport</Button>
      </div>
    </ProfileCard> },
    { id: "inbox", label: "Inbox", card: <ProfileCard title="Inbox">
      <p className="team-employee-preview-muted">nova@example.test · @nova in Slack</p>
      <ul>{inbox.map(message => <li key={message.from}>
        <ServiceMark name="Gmail" /><strong>{message.from}</strong><span className="team-employee-preview-muted">{message.subject}</span>
      </li>)}</ul>
    </ProfileCard> },
    { id: "integrations", label: "Integrations", card: <ProfileCard title="Integrations">
      <ul>{integrations.map(provider => <li key={provider.name}>
        <ServiceMark name={provider.name} /><span>{provider.detail}</span><Pill tone="done">Connected</Pill>
      </li>)}<li>
        <ServiceMark name="GitHub" /><span>GitHub</span>
        <Button tone="studio" size="sm" variant="outline" onClick={() => setDestination("Connect GitHub")}>Connect</Button>
      </li></ul>
    </ProfileCard> },
    { id: "tasks", label: "Tasks", card: <ProfileCard title="Current tasks">
      <ul>{tasks.map(task => <li key={task.key}>
        <Status status={task.status} /><code>{task.key}</code><span>{task.title}</span>
      </li>)}</ul>
    </ProfileCard> },
    { id: "activity", label: "Activity", card: <ProfileCard title="Activity">
      <ul className="team-employee-preview-muted">{activity.map(entry => <li key={entry.time}>
        <span>{entry.time}</span><span>{entry.text}</span>
      </li>)}</ul>
    </ProfileCard> },
  ];

  const activeSection = sections.find(item => item.id === section);
  return <section id="team-roster" className="team-gallery-frame team-employee-preview" aria-label="Nova’s employee profile">
    <header className="team-employee-preview-header">
      <Button tone="studio" size="sm" variant="ghost" onClick={onBack}><ArrowLeft size={13} aria-hidden />Back to app</Button>
      <span className="team-avatar team-employee-avatar" aria-hidden>N</span>
      <h1>Nova</h1><Pill tone="brand">Employee</Pill>
      <span className="team-employee-preview-muted">Support engineer · since Nov 2</span>
      <div className="team-employee-preview-actions">
        <Button tone="studio" size="md" variant="outline" onClick={() => setDestination("Message Nova")}><MessageSquare size={14} aria-hidden />Message</Button>
        <Button tone="studio" size="md" variant="outline" onClick={() => setDestination("Assign task to Nova")}><Plus size={14} aria-hidden />Assign task</Button>
        <Button tone="studio" size="md" onClick={teleport}><ExternalLink size={14} aria-hidden />Teleport</Button>
      </div>
    </header>
    <PageTabs label="Employee profile" items={[{ id: "overview", label: "Overview" }, ...sections]} value={section} onChange={setSection} />
    {section === "overview" ? <div className="team-employee-preview-columns" role="tabpanel" aria-label="Overview">
      <div>{sections.slice(0, 2).map(item => <div key={item.id}>{item.card}</div>)}</div>
      <div>{sections.slice(2).map(item => <div key={item.id}>{item.card}</div>)}</div>
    </div> : <div className="team-employee-preview-detail" role="tabpanel" aria-label={activeSection?.label}>{activeSection?.card}</div>}
  </section>;
}
