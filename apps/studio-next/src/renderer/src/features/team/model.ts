/**
 * Team view model: pure mappings from the platform roster, rabbits and the Activity inbox to what
 * the Team screens draw (15.1, 15.2, 33.1, 34.4). No React, no I/O, so it is tested directly.
 */
import { z } from "zod/v4";
import type { ActivityInboxItem, InboxActionType } from "@matrix-os/contracts/agents-orchestration";
import type { OrgUsage, TeamMember, TeamRosterPage } from "@matrix-os/contracts/team-org";
import type { RabbitRun, RabbitSummary } from "@matrix-os/contracts/rabbits";
import type { AgentStatus, AvatarColor, BrandName, MachineState, PillTone } from "@matrix-os/studio-ui";

export interface TeamPerson {
  id: string;
  name: string;
  /** Short title after the name: "Owner", "Engineer", "Admin". */
  title: string;
  /** Capability chips (15.1): "Codes", "Builds apps", "Shares apps". */
  tags: readonly string[];
  /** What they are on now; empty when unknown. */
  line: string;
  email?: string;
  /** Fixed avatar colour; otherwise derived from the id. */
  color?: AvatarColor;
}

export interface TeamEmployee {
  id: string;
  name: string;
  title: string;
  status: AgentStatus;
  computer: { name: string; state: MachineState } | null;
  integrations: readonly BrandName[];
  line: string;
  /** Work identity shown on the profile: "nova@acme.matrix.email · @nova in Slack". */
  identity: string;
}

export interface TeamGroup {
  id: string;
  name: string;
  members: ReadonlyArray<{ id: string; name: string; kind: "person" | "ai"; meta: string; needsYou?: boolean }>;
}

export interface TeamOrg { id: string; name: string; role: "org:admin" | "org:member" }

export interface TeamView {
  org: TeamOrg | null;
  people: readonly TeamPerson[];
  employees: readonly TeamEmployee[];
  groups: readonly TeamGroup[];
  /** Open tickets across sources; null when no ticket source is connected. */
  openTickets: number | null;
  ticketSources: readonly BrandName[];
  ticketsOnEmployees: number | null;
}

export const EMPTY_TEAM: TeamView = { org: null, people: [], employees: [], groups: [], openTickets: null, ticketSources: [], ticketsOnEmployees: null };

const ROLE_LABEL: Record<TeamMember["role"], string> = { "org:admin": "Admin", "org:member": "Member" };

export function personFromMember(member: TeamMember): TeamPerson {
  const fde = member.fde ? (member.fde.homeOrganizationName ? `FDE, ${member.fde.homeOrganizationName}` : "FDE") : null;
  return {
    id: member.actorId,
    name: member.displayName,
    title: fde ?? ROLE_LABEL[member.role],
    tags: [],
    line: "",
    ...(member.emailAddress ? { email: member.emailAddress } : {}),
  };
}

export function peopleFromRoster(page: TeamRosterPage): TeamPerson[] {
  return page.members.map(personFromMember);
}

/** Rabbit state (FR-17) to the one status lane every Studio row uses. */
export function rabbitStatus(state: RabbitSummary["status"]["state"]): AgentStatus {
  switch (state) {
    case "working": return "working";
    case "needs_you": return "needs-you";
    case "error": return "failed";
    case "offline": return "offline";
    default: return "idle";
  }
}

const STATUS_LINE: Record<AgentStatus, string> = {
  working: "Working",
  "needs-you": "Needs you",
  done: "Done",
  failed: "Last run failed",
  idle: "Idle",
  offline: "Computer offline",
};

export function employeeFromRabbit(rabbit: RabbitSummary): TeamEmployee {
  const status = rabbitStatus(rabbit.status.state);
  const integrations: BrandName[] = rabbit.workIdentity?.slack ? ["slack"] : [];
  const identity = [rabbit.workIdentity?.email, rabbit.workIdentity?.slack ? `${rabbit.workIdentity.slack} in Slack` : null].filter(Boolean).join(" · ");
  return {
    id: rabbit.rabbitId,
    name: rabbit.name,
    title: rabbit.role ?? rabbit.career,
    status,
    computer: { name: rabbit.home.label, state: rabbit.status.state === "offline" ? "offline" : "connected" },
    integrations,
    line: STATUS_LINE[status],
    identity,
  };
}

/** Only rabbits with a role and a work identity are AI employees (spec 2789, `isRabbitEmployee`). */
export function employeesFromRabbits(rabbits: readonly RabbitSummary[]): TeamEmployee[] {
  return rabbits.filter((rabbit) => rabbit.employee).map(employeeFromRabbit);
}

const plural = (count: number, one: string, many: string) => `${count} ${count === 1 ? one : many}`;

/** Header subtitle (15.1): "Acme Studio · 3 people · 3 AI employees"; without an org, "Just you". */
export function teamSubtitle(view: TeamView): string {
  if (!view.org) return view.employees.length ? `Just you · ${plural(view.employees.length, "AI employee", "AI employees")}` : "Just you";
  return [view.org.name, plural(view.people.length, "person", "people"), plural(view.employees.length, "AI employee", "AI employees")].join(" · ");
}

/** Sidebar groups: org groups when the platform has them, else People and AI employees. */
export function defaultGroups(view: Pick<TeamView, "people" | "employees">): TeamGroup[] {
  const groups: TeamGroup[] = [];
  if (view.people.length) groups.push({ id: "people", name: "People", members: view.people.map((person) => ({ id: person.id, name: person.name, kind: "person" as const, meta: person.title })) });
  if (view.employees.length) {
    groups.push({
      id: "ai",
      name: "AI employees",
      members: view.employees.map((employee) => ({
        id: employee.id, name: employee.name, kind: "ai" as const,
        meta: employee.status === "needs-you" ? `${employee.title} · needs you` : employee.title,
        needsYou: employee.status === "needs-you",
      })),
    });
  }
  return groups;
}

export function matchesSearch(query: string, ...fields: ReadonlyArray<string | undefined>): boolean {
  const needle = query.trim().toLowerCase();
  if (!needle) return true;
  return fields.some((field) => field?.toLowerCase().includes(needle));
}

// ---------------------------------------------------------------------------
// Activity inbox (34.4)

export type InboxTab = "all" | "agents" | "rabbits" | "computers";

export interface InboxButton { type: InboxActionType; label: string; primary: boolean }

export interface InboxRowView {
  id: string;
  /** Lead glyph family: an agent, a rabbit (or other source), or a computer. */
  lead: "agent" | "rabbit" | "computer" | "github" | "mail";
  /** "ux-pass · codex · Main computer". */
  context: string;
  title: string;
  preview: string;
  pill: { label: string; tone: PillTone } | null;
  buttons: readonly InboxButton[];
}

const PILL: Record<string, { label: string; tone: PillTone }> = {
  needs_you: { label: "Needs you", tone: "needs-you" },
  failed: { label: "Failed", tone: "failed" },
  stalled: { label: "Stalled", tone: "needs-you" },
  done: { label: "Done", tone: "done" },
};

const NEEDS_YOU_KINDS = new Set(["approval", "question", "decision", "deadlock"]);
export function inboxPillKey(kind: string): keyof typeof PILL | "info" {
  if (NEEDS_YOU_KINDS.has(kind)) return "needs_you";
  if (kind === "failed" || kind === "stalled" || kind === "done") return kind;
  return kind.includes(".") ? "needs_you" : "info";
}

export function inboxLead(item: Pick<ActivityInboxItem, "source" | "target">): InboxRowView["lead"] {
  if (item.source === "computer" || item.target.kind === "computer") return "computer";
  if (item.source === "rabbit" || item.target.kind === "rabbit") return "rabbit";
  return "agent";
}

const SOURCE_LABEL: Record<string, string> = {
  terminal: "Terminal", coding_agent: "Agent", approval: "Approval", watchdog: "Watchdog", race: "Race",
  chat: "Chat", rabbit: "Rabbit", computer: "Computer", decision: "Question",
};
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** Who raised the item: the pane name when it has one, else a readable source label (never a raw id). */
function inboxName(item: ActivityInboxItem): string {
  if (item.target.kind === "terminal" || item.target.kind === "approval") return item.target.tabId;
  const ref = item.sourceRef.split(":").at(-1) ?? "";
  if (ref && !UUID.test(ref) && /^[\w .-]{1,40}$/.test(ref)) return ref;
  return SOURCE_LABEL[item.source] ?? "Activity";
}

export function inboxRow(item: ActivityInboxItem, computerLabel: (id: string) => string | undefined = () => undefined): InboxRowView {
  const computer = item.computerId ? computerLabel(item.computerId) ?? item.computerId : null;
  const name = inboxName(item);
  const context = [name, item.harness, computer].filter((part): part is string => Boolean(part)).join(" · ");
  const pillKey = inboxPillKey(item.kind);
  return {
    id: item.id,
    lead: inboxLead(item),
    context,
    title: item.title,
    preview: item.preview ?? "",
    pill: pillKey === "info" ? null : PILL[pillKey]!,
    buttons: item.actions.map((action, index) => ({ type: action.type, label: action.label, primary: index === 0 })),
  };
}

export function inboxTabs(counts: { byFilter: Record<InboxTab, number> } | null): ReadonlyArray<{ value: InboxTab; label: string }> {
  const n = (tab: InboxTab) => counts?.byFilter[tab] ?? 0;
  return [
    { value: "all", label: `All · ${n("all")}` },
    { value: "agents", label: `Agents · ${n("agents")}` },
    { value: "rabbits", label: `Rabbits · ${n("rabbits")}` },
    { value: "computers", label: `Computers · ${n("computers")}` },
  ];
}

// ---------------------------------------------------------------------------
// Analytics (33.1) and AI employee activity (15.2)

export interface AnalyticsTile { label: string; value: string; sub: string; subTone?: "done" | "muted" }

export function formatUsd(cents: number): string {
  const dollars = cents / 100;
  return dollars >= 1000 ? `$${Math.round(dollars).toLocaleString("en-US")}` : `$${dollars.toFixed(2)}`;
}

/** Live 33.1 tiles from the facts the platform has (spend, requests, active people). */
export function analyticsTiles(usage: OrgUsage): AnalyticsTile[] {
  const perRequest = usage.requests ? formatUsd(Math.round(usage.totalCents / usage.requests)) : "–";
  return [
    { label: "AI spend", value: formatUsd(usage.totalCents), sub: `${usage.month}` },
    { label: "Requests", value: usage.requests.toLocaleString("en-US"), sub: `${perRequest} per request` },
    { label: "Active people", value: String(usage.activePeople), sub: `of ${usage.memberCount} members` },
  ];
}

const RUN_LABEL: Record<RabbitRun["status"], string> = {
  queued: "Queued", running: "Running", waiting_person: "Waiting for you", waiting_capacity: "Waiting for a computer",
  blocked: "Blocked", completed: "Finished", failed: "Failed", cancelled: "Cancelled",
};
const TRIGGER_LABEL: Record<RabbitRun["trigger"], string> = { chat: "from chat", schedule: "on schedule", hand_off: "handed off" };

export function runLine(run: RabbitRun, now: Date = new Date()): { when: string; text: string } {
  const started = new Date(run.startedAt);
  const sameDay = started.toDateString() === now.toDateString();
  const when = sameDay
    ? started.toLocaleTimeString("en-GB", { hour: "2-digit", minute: "2-digit" })
    : now.getTime() - started.getTime() < 2 * 86_400_000 ? "Yesterday" : started.toLocaleDateString("en-US", { month: "short", day: "numeric" });
  return { when, text: `${RUN_LABEL[run.status]} ${TRIGGER_LABEL[run.trigger]}` };
}

// ---------------------------------------------------------------------------
// Invites

const Email = z.email().max(320);

/** Splits "a@x.co, b@y.co\nc@z.co" into unique addresses; returns the bad ones separately. */
export function parseEmails(text: string): { valid: string[]; invalid: string[] } {
  const seen = new Set<string>();
  const valid: string[] = [];
  const invalid: string[] = [];
  for (const raw of text.split(/[\s,;]+/)) {
    const email = raw.trim();
    if (!email) continue;
    const key = email.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    (Email.safeParse(email).success ? valid : invalid).push(email);
  }
  return { valid, invalid };
}
