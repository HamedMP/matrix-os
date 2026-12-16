/**
 * Work across computers (stack F4, the Matrix 2.0 design file): manifests only.
 * Server-safe (no React), loaded by the gateway and the kernel. Bound shapes
 * follow the `computers.*`, `runs.*` and `prs.get` operations.
 *
 * `chat.command` and `decision.gate` are trust prompts (spec → Protected core):
 * these blocks only show that one is pending. The buttons that answer it are
 * drawn by the host, so neither block has an approve or choose event.
 */
import { z } from "zod/v4";
import { blockManifest } from "#blocks/manifest";
import { ROWS, RowSelect } from "#blocks/manifests/data";

const Id = z.object({ id: z.string().max(80) });

export const agentTreeManifest = blockManifest({
  type: "agent.tree",
  version: 1,
  category: "agent",
  summary: "Pinned and running agents with their children, provider, computer and status.",
  props: z.object({ label: z.string().max(60).default("Agents"), search: z.boolean().default(true) }),
  binds: { agents: { kind: "tree" } },
  events: { agentSelect: Id },
  size: { minSpan: 3, idealSpan: 3, minHeight: 6 },
  use: ["a sidebar of every agent and the agents they started"],
  avoid: ["agents grouped by status: use agent.board", "one run's workers as a diagram: use run.graph"],
  examples: [{ prompt: "All my agents and their children", node: { id: "n_agents", type: "agent.tree", bind: { agents: "runs" }, actions: { agentSelect: { op: "view.open", input: { agent: "{{ id }}" } } } } }],
  empty: "No agents running",
  a11y: { role: "tree", label: "Agents" },
  copy: ["label"],
});

export const agentChildrenManifest = blockManifest({
  type: "agent.children",
  version: 1,
  category: "agent",
  summary: "The agents one agent started, as cards with status, provider, computer and latest step.",
  props: z.object({ label: z.string().max(60).default("Children") }),
  binds: { children: ROWS },
  events: { agentSelect: RowSelect },
  size: { minSpan: 4, idealSpan: 8, minHeight: 2 },
  use: ["the workers under one agent, side by side"],
  avoid: ["a whole run with its coordinator: use run.graph"],
  examples: [{ prompt: "What release-0.1.34 started", node: { id: "n_kids", type: "agent.children", bind: { children: "run | pick:children" }, actions: { agentSelect: { op: "view.open", input: { agent: "{{ row.id }}" } } } } }],
  empty: "No children yet",
  a11y: { role: "list", label: "Children" },
  copy: ["label"],
});

export const prCardManifest = blockManifest({
  type: "pr.card",
  version: 1,
  category: "code",
  summary: "One pull request with its branches, checks and diff stats.",
  props: z.object({}),
  binds: { pr: { kind: "any" } },
  events: {},
  size: { minSpan: 4, idealSpan: 6, minHeight: 2 },
  use: ["a pull request an agent opened"],
  avoid: ["the changed lines themselves: use diff"],
  examples: [{ prompt: "The pull request review-ux opened", node: { id: "n_pr", type: "pr.card", bind: { pr: "pr" } } }],
  empty: "No pull request",
  a11y: { role: "article", label: "Pull request" },
});

export const linksPanelManifest = blockManifest({
  type: "links.panel",
  version: 1,
  category: "nav",
  summary: "What links to and from this page: children, results on the page and backlinks.",
  props: z.object({ label: z.string().max(60).default("Links") }),
  binds: { children: ROWS, results: ROWS, backlinks: ROWS },
  events: { open: RowSelect },
  size: { minSpan: 3, idealSpan: 4, minHeight: 3 },
  use: ["a side panel beside a run or a note"],
  avoid: ["a plain list of records: use list"],
  examples: [{ prompt: "What this run links to", node: { id: "n_links", type: "links.panel", bind: { children: "run | pick:children", results: "results", backlinks: "backlinks" }, actions: { open: { op: "view.open", input: { id: "{{ row.id }}" } } } } }],
  empty: "No links yet",
  a11y: { role: "region", label: "Links" },
  copy: ["label"],
});

export const runGraphManifest = blockManifest({
  type: "run.graph",
  version: 1,
  category: "agent",
  summary: "A run as a diagram: the coordinator above its workers, each on its computer.",
  props: z.object({ label: z.string().max(60).default("Run") }),
  binds: { run: { kind: "tree" } },
  events: { nodeSelect: Id },
  size: { minSpan: 6, idealSpan: 8, minHeight: 5 },
  use: ["a coordinator and its workers across computers"],
  avoid: ["a flat list of agents: use agent.children"],
  examples: [{ prompt: "Show the release run", node: { id: "n_run", type: "run.graph", bind: { run: "run" }, actions: { nodeSelect: { op: "view.open", input: { agent: "{{ id }}" } } } } }],
  empty: "No run yet",
  a11y: { role: "tree", label: "Run" },
  copy: ["label"],
});

export const runLogManifest = blockManifest({
  type: "run.log",
  version: 1,
  category: "agent",
  summary: "A run's log, one timed line per step, with an optional Pause all.",
  props: z.object({ title: z.string().max(60).default("Log"), max: z.int().min(1).max(200).default(50) }),
  binds: { entries: { kind: "rows", of: { kind: "record", fields: { at: { kind: "date" }, text: { kind: "string" } } } } },
  events: { pause: z.object({}) },
  size: { minSpan: 4, idealSpan: 6, minHeight: 3 },
  use: ["what a coordinator did, in order"],
  avoid: ["a command's own output: use terminal"],
  examples: [{ prompt: "The coordinator's log with a pause button", node: { id: "n_log", type: "run.log", props: { title: "Coordinator log" }, bind: { entries: "runLog" }, actions: { pause: { op: "runs.pause", input: { run: "{{ params.run }}" } } } } }],
  empty: "Nothing logged yet",
  a11y: { role: "log", label: "Log" },
  copy: ["title"],
});

export const handoffCardManifest = blockManifest({
  type: "handoff.card",
  version: 1,
  category: "agent",
  summary: "One agent handing work to another, with each one's computer and what was passed.",
  props: z.object({ title: z.string().max(60).default("Handoff") }),
  binds: { handoff: { kind: "any" } },
  events: {},
  size: { minSpan: 3, idealSpan: 6, minHeight: 2 },
  use: ["work moving between agents or computers"],
  avoid: ["a whole run: use run.graph"],
  examples: [{ prompt: "What review-ux handed on", node: { id: "n_hand", type: "handoff.card", bind: { handoff: "handoffs | first" } } }],
  empty: "No handoff yet",
  a11y: { role: "article", label: "Handoff" },
  copy: ["title"],
});

export const computerListManifest = blockManifest({
  type: "computer.list",
  version: 1,
  category: "system",
  summary: "The owner's computers, online or not, with how many agents each is running.",
  props: z.object({ title: z.string().max(60).default("Computers") }),
  binds: { computers: ROWS },
  events: { computerSelect: RowSelect },
  size: { minSpan: 4, idealSpan: 6, minHeight: 3 },
  use: ["where work can run", "which computers are online"],
  avoid: ["switching between computers: use computer.tabs"],
  examples: [{ prompt: "My computers", node: { id: "n_comp", type: "computer.list", bind: { computers: "computers" }, actions: { computerSelect: { op: "view.open", input: { computer: "{{ row.id }}" } } } } }],
  empty: "No computers yet",
  a11y: { role: "region", label: "Computers" },
  copy: ["title"],
});

export const computerTabsManifest = blockManifest({
  type: "computer.tabs",
  version: 1,
  category: "nav",
  summary: "Tabs that switch between the owner's computers, with an optional add button.",
  props: z.object({ label: z.string().max(60).default("Computers") }),
  binds: { computers: ROWS, current: { kind: "string" } },
  events: { change: Id, add: z.object({}) },
  size: { minSpan: 4, idealSpan: 8, minHeight: 1 },
  use: ["the top of a per-computer view"],
  avoid: ["computers with their state and agents: use computer.list"],
  examples: [{ prompt: "Tabs for my computers", node: { id: "n_ct", type: "computer.tabs", bind: { computers: "computers", current: "state.computer" }, actions: { change: { op: "state.set", input: { computer: "{{ id }}" } } } } }],
  empty: "No computers yet",
  a11y: { role: "tablist", label: "Computers" },
  copy: ["label"],
  isEmpty: (data) => !Array.isArray(data.computers) || data.computers.length === 0,
});

export const PAGE_TABS = ["page", "terminal", "files", "changes"] as const;

export const pageTabsManifest = blockManifest({
  type: "page.tabs",
  version: 1,
  category: "nav",
  summary: "Where a page sits, then tabs for its page, terminal, files and changes.",
  props: z.object({
    tabs: z.array(z.enum(PAGE_TABS)).min(1).max(4).refine((tabs) => new Set(tabs).size === tabs.length, "Tabs must be unique").default([...PAGE_TABS]),
    selected: z.enum(PAGE_TABS).optional(),
    label: z.string().max(60).default("Page"),
  }),
  binds: { trail: { kind: "rows", of: { kind: "string" } } },
  events: { change: z.object({ value: z.enum(PAGE_TABS) }) },
  size: { minSpan: 4, idealSpan: 8, minHeight: 1 },
  use: ["the header of a run or worktree page"],
  avoid: ["tabs with owner-chosen names: use nav.tabs"],
  examples: [{ prompt: "Page, terminal, files and changes for this release", node: { id: "n_pt", type: "page.tabs", bind: { trail: "breadcrumbs" }, actions: { change: { op: "state.set", input: { tab: "{{ value }}" } } } } }],
  empty: "Nothing here yet",
  a11y: { role: "tablist", label: "Page" },
  copy: ["label"],
  isEmpty: () => false,
});

export const statusBarManifest = blockManifest({
  type: "status.bar",
  version: 1,
  category: "system",
  summary: "A bar at the bottom: computers online, the current branch, agents running and waiting.",
  props: z.object({}),
  binds: { computers: ROWS, agents: ROWS, branch: { kind: "string" } },
  events: { shortcuts: z.object({}) },
  size: { minSpan: 6, idealSpan: 12, minHeight: 1 },
  use: ["the bottom edge of a work space"],
  avoid: ["a full list of agents: use agent.board"],
  examples: [{ prompt: "A status bar at the bottom", node: { id: "n_bar", type: "status.bar", bind: { computers: "computers", agents: "agents", branch: "project | pick:branch" } } }],
  empty: "Nothing running",
  a11y: { role: "contentinfo", label: "Status" },
});

export const chatCommandManifest = blockManifest({
  type: "chat.command",
  version: 1,
  category: "chat",
  summary: "Shows that an agent is waiting to run a command; the host draws the answer.",
  props: z.object({}),
  binds: { command: { kind: "any" } },
  events: { review: Id },
  size: { minSpan: 4, idealSpan: 8, minHeight: 2 },
  use: ["a pending command approval inside a run or chat view"],
  avoid: ["answering the approval: only the host prompt can"],
  examples: [{ prompt: "Show the command split-pr-1 is waiting on", node: { id: "n_cmd", type: "chat.command", bind: { command: "approvals | filter:agent=split-pr-1 | first" }, actions: { review: { op: "view.open", input: { approval: "{{ id }}" } } } } }],
  empty: "No command waiting",
  a11y: { role: "article", label: "Command" },
});

export const decisionGateManifest = blockManifest({
  type: "decision.gate",
  version: 1,
  category: "agent",
  summary: "Shows a decision workers are waiting on and its options; the host draws the choice.",
  props: z.object({}),
  binds: { gate: { kind: "any" } },
  events: { review: Id },
  size: { minSpan: 4, idealSpan: 6, minHeight: 3 },
  use: ["workers who disagree and need the owner to pick"],
  avoid: ["choosing an option: only the host prompt can"],
  examples: [{ prompt: "The decision the run is waiting on", node: { id: "n_gate", type: "decision.gate", bind: { gate: "gates | first" }, actions: { review: { op: "view.open", input: { gate: "{{ id }}" } } } } }],
  empty: "No decision waiting",
  a11y: { role: "article", label: "Decision" },
});
