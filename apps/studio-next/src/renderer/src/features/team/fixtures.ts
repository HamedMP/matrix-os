/**
 * DESIGN FIXTURE (dev builds, `?fixture=figma` only): the Acme Studio team drawn in Figma 15.1
 * (3081:30306), Nova's profile (15.2 3081:30765), the Team board (5.7 3065:20582), Org analytics
 * (33.1 3138:85252) and the Activity inbox (34.4 3147:89277). Never shown with live data.
 */
import type { AnalyticsTile, InboxRowView, TeamGroup, TeamView } from "./model";

export const FIGMA_TEAM: TeamView = {
  org: { id: "org_acme", name: "Acme Studio", role: "org:admin" },
  people: [
    { id: "user_yuhan", name: "Yuhan", title: "Owner", tags: ["Codes", "Builds apps", "Shares apps"], line: "Working on ENG-732 · 2 agents running", color: "violet" },
    { id: "user_nima", name: "Nima", title: "Engineer", tags: ["Codes", "Builds apps"], line: "Reviewing PR #3761", color: "cyan" },
    { id: "user_amin", name: "Amin", title: "Design", tags: ["Builds apps", "Shares apps"], line: "Shared “Launch plan” with the org", color: "amber" },
  ],
  employees: [
    { id: "bot_nova", name: "Nova", title: "Support engineer", status: "working", computer: { name: "nova-vm", state: "connected" }, integrations: ["gmail", "slack", "linear"], line: "Triaging 6 new issues · ENG", identity: "nova@acme.matrix.email · @nova in Slack" },
    { id: "bot_rex", name: "Rex", title: "QA engineer", status: "needs-you", computer: { name: "rex-vm", state: "connected" }, integrations: ["github", "slack"], line: "Wants approval to run the soak test", identity: "rex@acme.matrix.email · @rex in Slack" },
    { id: "bot_mila", name: "Mila", title: "Ops analyst", status: "idle", computer: { name: "mila-vm", state: "connected" }, integrations: ["googledrive", "slack", "stripe"], line: "Weekly spend report sent Monday", identity: "mila@acme.matrix.email · @mila in Slack" },
  ],
  groups: [
    { id: "eng", name: "Engineering", members: [
      { id: "user_yuhan", name: "Yuhan", kind: "person", meta: "Owner" },
      { id: "user_nima", name: "Nima", kind: "person", meta: "Engineer" },
      { id: "bot_nova", name: "Nova", kind: "ai", meta: "Support · AI" },
      { id: "bot_rex", name: "Rex", kind: "ai", meta: "QA · needs you", needsYou: true },
    ] },
    { id: "design-ops", name: "Design & Ops", members: [
      { id: "user_amin", name: "Amin", kind: "person", meta: "Design" },
      { id: "bot_mila", name: "Mila", kind: "ai", meta: "Ops · AI" },
    ] },
  ] satisfies TeamGroup[],
  openTickets: 23,
  ticketSources: ["linear", "github", "gitlab", "jira"],
  ticketsOnEmployees: 9,
};

/** 33.1 sidebar "Handoffs · 3". */
export const FIGMA_HANDOFFS = [
  { id: "eng-812", title: "ENG-812 billing", meta: "Nova → Nima" },
  { id: "eng-732", title: "ENG-732 Studio", meta: "Yuhan" },
  { id: "eng-640", title: "ENG-640 soak test", meta: "Rex" },
] as const;

/** 15.2 Nova: the parts the platform has no route for yet. */
export const FIGMA_NOVA = {
  since: "since Nov 2",
  computerMeta: "cpx22 · eu-central · 3 apps open",
  integrations: [
    { brand: "gmail", label: "Gmail (own address)", connected: true },
    { brand: "slack", label: "Slack (@nova)", connected: true },
    { brand: "linear", label: "Linear", connected: true },
    { brand: "github", label: "GitHub", connected: false },
  ],
  inbox: [
    { from: "Customer · Ines", text: "Can't sign in after update" },
    { from: "Linear", text: "6 new issues in ENG triage" },
    { from: "Yuhan", text: "Please check the soak test logs" },
  ],
  tasks: [
    { id: "ENG-751", title: "Reply to sign-in reports with workaround", status: "working" },
    { id: "ENG-748", title: "Label and route new issues", status: "done" },
    { id: "ENG-740", title: "Draft FAQ for 0.1.34", status: "idle" },
  ],
  activity: [
    { when: "09:40", text: "Replied to 4 customer emails" },
    { when: "09:12", text: "Triaged 6 issues, assigned 2 to Rex" },
    { when: "Yesterday", text: "Posted weekly support digest to #support" },
  ],
} as const;

/** 33.1 Org analytics · finna.ai · December. */
export const FIGMA_ANALYTICS = {
  title: "Org analytics · finna.ai",
  month: "December",
  tiles: [
    { label: "Hours saved", value: "1,240 h", sub: "+18% vs Nov", subTone: "done" },
    { label: "Tasks done by agents", value: "3,812", sub: "of 4,410 started" },
    { label: "PRs merged", value: "186", sub: "92% via Factory" },
    { label: "Cost per task", value: "$0.84", sub: "AI spend $3,204" },
    { label: "Value vs spend", value: "19×", sub: "$62k value", subTone: "done" },
  ] satisfies AnalyticsTile[],
  adoption: [
    { team: "Engineering", pct: 92, saved: "820 h saved" },
    { team: "Operations", pct: 71, saved: "260 h saved" },
    { team: "Finance", pct: 55, saved: "110 h saved" },
    { team: "Sales", pct: 38, saved: "50 h saved" },
  ],
  people: [
    { name: "Yuhan", tasks: "412 tasks", spend: "$310 AI" },
    { name: "Nima", tasks: "388 tasks", spend: "$290 AI" },
    { name: "Amin", tasks: "301 tasks", spend: "$205 AI" },
  ],
} as const;

/** 34.4 Activity inbox · everything that needs you. */
export const FIGMA_INBOX: { counts: { all: number; agents: number; rabbits: number; computers: number }; rows: InboxRowView[] } = {
  counts: { all: 6, agents: 3, rabbits: 2, computers: 1 },
  rows: [
    { id: "f1", lead: "agent", context: "ux-pass · codex · Main computer", title: "Wants to push ux/settings", preview: "Policy asks before push. 3 files changed; tests pass.", pill: { label: "Needs you", tone: "needs-you" },
      buttons: [{ type: "approve", label: "Approve push", primary: true }, { type: "open", label: "Show diff", primary: false }, { type: "ask_why", label: "Ask why", primary: false }] },
    { id: "f2", lead: "github", context: "PR Reviewer rabbit", title: "Found 2 issues in PR #4133", preview: "A missing timeout on fetch, and an unused export.", pill: { label: "Needs you", tone: "needs-you" },
      buttons: [{ type: "approve", label: "Post review", primary: true }, { type: "open", label: "Edit first", primary: false }, { type: "dismiss", label: "Dismiss", primary: false }] },
    { id: "f3", lead: "mail", context: "Replies You Owe rabbit", title: "Theo is waiting on the pricing doc", preview: "Suggested reply: “Sending tonight, here's the draft link.”", pill: { label: "Needs you", tone: "needs-you" },
      buttons: [{ type: "reply", label: "Send reply", primary: true }, { type: "open", label: "Edit", primary: false }, { type: "snooze", label: "Snooze 1 day", primary: false }] },
    { id: "f4", lead: "computer", context: "kiki-staging", title: "Computer is reconnecting for 12 minutes", preview: "Agents on it are paused.", pill: { label: "Needs you", tone: "needs-you" },
      buttons: [{ type: "retry", label: "Restart computer", primary: true }, { type: "open", label: "Move agents", primary: false }] },
  ],
};

/** 5.7 Team board · matrix-os (synced with Linear ENG). */
export type BoardCardTone = "working" | "done" | "neutral" | "info";
export interface BoardCard {
  id: string;
  priority?: string;
  title: string;
  who: { kind: "unassigned" } | { kind: "person"; initials: string; name: string } | { kind: "agent"; agent: string; name: string; mono?: boolean };
  badge?: { label: string; tone: BoardCardTone };
}
export const FIGMA_BOARD: { title: string; meta: string; columns: Array<{ id: string; title: string; cards: BoardCard[] }>; who: Array<{ id: string; name: string; line: string; lead: { kind: "person"; initials: string } | { kind: "agent"; agent: string }; status: "working" | "idle" | "needs-you" | "done" }> } = {
  title: "Team board",
  meta: "matrix-os · synced with Linear ENG",
  columns: [
    { id: "backlog", title: "Backlog", cards: [
      { id: "ENG-820", priority: "P2", title: "Show add-on credit in Billing", who: { kind: "unassigned" } },
      { id: "ENG-818", title: "Fleet inbox: sync seen state", who: { kind: "unassigned" } },
      { id: "ENG-816", title: "Mobile: quota bars in Settings", who: { kind: "person", initials: "AP", name: "Ana P." }, badge: { label: "Todo", tone: "neutral" } },
    ] },
    { id: "progress", title: "In progress", cards: [
      { id: "ENG-812", title: "Dark-mode toggle in Appearance", who: { kind: "agent", agent: "claude", name: "build", mono: true }, badge: { label: "Working", tone: "working" } },
      { id: "ENG-815", priority: "P1", title: "Swarm list keyboard navigation", who: { kind: "unassigned" } },
      { id: "ENG-809", title: "Binary frames on the terminal socket", who: { kind: "person", initials: "A", name: "Amin" } },
      { id: "ENG-811", title: "terminal reconnect job", who: { kind: "agent", agent: "codex", name: "Main", mono: true } },
    ] },
    { id: "review", title: "In review", cards: [
      { id: "ENG-807", title: "Ship card for factory runs", who: { kind: "agent", agent: "claude", name: "pool", mono: true }, badge: { label: "5/5 · PR #214", tone: "done" } },
      { id: "ENG-804", title: "Terminal search across machines", who: { kind: "person", initials: "SK", name: "Sara K." }, badge: { label: "PR #4061", tone: "info" } },
    ] },
    { id: "done", title: "Done", cards: [
      { id: "ENG-801", title: "Limit-hit switch dialog", who: { kind: "agent", agent: "codex", name: "Main", mono: true }, badge: { label: "Merged", tone: "done" } },
      { id: "ENG-799", title: "Master chat scopes", who: { kind: "person", initials: "ME", name: "You" }, badge: { label: "Merged", tone: "done" } },
    ] },
  ],
  who: [
    { id: "w1", name: "Sara K.", line: "ENG-804 · reviewing in Files", lead: { kind: "person", initials: "SK" }, status: "working" },
    { id: "w2", name: "Amin", line: "ENG-809 · terminal on Main computer", lead: { kind: "person", initials: "A" }, status: "working" },
    { id: "w3", name: "Ana P.", line: "away · back 14:00", lead: { kind: "person", initials: "AP" }, status: "idle" },
    { id: "w4", name: "claude · build-server", line: "ENG-812 · running visual check", lead: { kind: "agent", agent: "claude" }, status: "working" },
    { id: "w5", name: "codex · Main computer", line: "ENG-811 · waiting for Amin", lead: { kind: "agent", agent: "codex" }, status: "needs-you" },
    { id: "w6", name: "claude · team pool", line: "ENG-807 · ship card ready", lead: { kind: "agent", agent: "claude" }, status: "done" },
  ],
};

/** 15.4 Assign picker rows. */
export const FIGMA_ASSIGNEES = {
  people: [
    { id: "sara", initials: "SK", name: "Sara K.", meta: "1 active" },
    { id: "amin", initials: "A", name: "Amin", meta: "2 active" },
    { id: "ana", initials: "AP", name: "Ana P.", meta: "away" },
  ],
  agents: [
    { id: "claude-build", agent: "claude", name: "claude on build-server", meta: "free slot" },
    { id: "codex-main", agent: "codex", name: "codex on Main computer", meta: "5h 61%" },
    { id: "pool", agent: "pool", name: "Team pool worker", meta: "2 of 8 busy" },
  ],
} as const;
