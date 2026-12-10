import type { AgentNode } from "@matrix-os/contracts/agents-orchestration";
import type { AgentKind } from "@matrix-os/studio-ui";
import type { StudioComputer } from "@/platform/computers";
import type { SessionRow } from "@/platform/feature";
import { nodeStatus, visibleOnRunning, type NodeEntry } from "@/features/agents/running-model";
import type { PaneTarget } from "@/features/terminals/layout";
import { agentOf, displayPath, factsKey, metaOf, statusOf, type TerminalFacts } from "@/features/terminals/model";
import type { StudioProject } from "../projects";
import type { SbItem, SbProject, SbSpace, SbSplit, SidebarData } from "./model";
import { spaceColorFor, type SpacesDoc } from "./spaces";

/**
 * Pure: the computers' real state → `SidebarData` for the model.
 *
 * - Spaces: one per terminal workspace (the computer's `main`, each project's workspace, adopted
 *   Herdr spaces), named by the computer's address directory, then the person's local spaces.
 * - Projects ("from repos"): the computer's registered projects, plus repos found in terminal
 *   folders (`~/projects/<name>`) with no setup.
 * - Rows: agent nodes (a node with a live terminal is one row with that terminal's status),
 *   terminals no agent owns, chats; splits from the open terminal tabs' pane trees.
 */

export type ItemRef =
  | { type: "terminal"; target: PaneTarget; revision?: number; name: string }
  | { type: "agent"; slot: string; node: AgentNode; target: PaneTarget | null; name: string; revision?: number }
  | { type: "chat"; row: SessionRow };
export type SplitRef = { type: "split"; shellTabId: string };

export interface OpenSplit { shellTabId: string; targets: PaneTarget[]; active: boolean }

export interface AssembleInput {
  computers: readonly StudioComputer[];
  facts: readonly TerminalFacts[];
  nodes: readonly NodeEntry[];
  chats: readonly SessionRow[];
  projects: Readonly<Record<string, readonly StudioProject[]>>;
  splits: readonly OpenSplit[];
  /** `${computer}:${workspaceId}` → address-space name from the directory ("main", "factory"). */
  spaceNames: Readonly<Record<string, string>>;
  local: SpacesDoc;
  /** Facts key of the terminal shown in the active tab. */
  activeKey: string | null;
  now: number;
}

const HARNESS: Record<string, AgentKind> = { claude: "claude", codex: "codex", opencode: "opencode", pi: "pi", hermes: "hermes", agy: "antigravity", antigravity: "antigravity" };
const RAW_PROJECT_ID = /^proj_[0-9a-f-]{8,}$/i;
const REPO_FOLDER =/^(?:~\/|\/home\/[^/]+\/)?projects\/([A-Za-z0-9][\w.-]{0,62})(?:\/|$)/;

const time = (iso: string | undefined): number | null => {
  const at = iso ? Date.parse(iso) : NaN;
  return Number.isFinite(at) ? at : null;
};

export function assembleSidebarData(input: AssembleInput): SidebarData {
  const slots = new Set(input.computers.map((computer) => computer.slot));
  const factsByKey = new Map(input.facts.map((facts) => [facts.key, facts]));

  // ---- projects -----------------------------------------------------------------------------
  const projects: SbProject[] = [];
  const projectIds = new Map<string, string>(); // `${slot}:${gatewayId}` and `${slot}:slug:${slug}` → sidebar id
  for (const computer of input.computers) {
    for (const project of input.projects[computer.slot] ?? []) {
      const id = `${computer.slot}:${project.id}`;
      projects.push({ id, computer: computer.slot, name: project.name, letter: project.name.charAt(0).toLowerCase() || "p", ...(project.behind ? { behind: project.behind } : {}) });
      projectIds.set(id, id);
      projectIds.set(`${computer.slot}:slug:${project.slug.toLowerCase()}`, id);
    }
  }
  const folderProject = (slot: string, cwd: string): string | null => {
    const name = REPO_FOLDER.exec(cwd)?.[1];
    if (!name) return null;
    const known = projectIds.get(`${slot}:slug:${name.toLowerCase()}`);
    if (known) return known;
    const id = `${slot}:dir:${name}`;
    if (!projects.some((project) => project.id === id)) projects.push({ id, computer: slot, name, letter: name.charAt(0).toLowerCase() });
    return id;
  };
  const projectOfFacts = (facts: TerminalFacts): string | null => {
    if (facts.projectId) {
      const id = projectIds.get(`${facts.computer}:${facts.projectId}`);
      if (id) return id;
    }
    return folderProject(facts.computer, facts.cwd);
  };

  // ---- derived spaces (one per workspace) ---------------------------------------------------
  const spaces = new Map<string, SbSpace>();
  const mainOf = new Map<string, string>();
  const derive = (slot: string, workspaceId: string, projectId: string | undefined): string => {
    const id = `${slot}:${workspaceId}`;
    if (spaces.has(id)) return id;
    const project = projectId ? input.projects[slot]?.find((candidate) => candidate.id === projectId) : undefined;
    // A project workspace's address space is its raw project id: the project's slug reads better.
    const directory = input.spaceNames[id] && !RAW_PROJECT_ID.test(input.spaceNames[id]!) ? input.spaceNames[id] : undefined;
    const name = input.local.names[id] ?? project?.slug ?? directory ?? (projectId ? "project" : workspaceId === "local" ? "local" : "main");
    spaces.set(id, {
      id, computer: slot, name, color: input.local.colors[id] ?? spaceColorFor(id), local: false,
      ...(project ? { repo: project.name, ...(project.behind ? { behind: project.behind } : {}) } : {}),
    });
    if (!projectId && !mainOf.has(slot)) mainOf.set(slot, id);
    return id;
  };
  for (const facts of input.facts) if (slots.has(facts.computer)) derive(facts.computer, facts.workspaceId, facts.projectId);

  // ---- rows ---------------------------------------------------------------------------------
  const items: SbItem[] = [];
  const localSpaces = new Map(input.local.spaces.filter((space) => slots.has(space.computer)).map((space) => [space.id, space]));
  const spaceFor = (key: string, slot: string, derived: string): string => {
    const member = input.local.members[key];
    return member && localSpaces.get(member)?.computer === slot ? member : derived;
  };
  const now = new Date(input.now);
  const owned = new Map<string, string>(); // terminal facts key → agent row key

  for (const { node, slot } of input.nodes) {
    if (!slots.has(slot)) continue;
    const terminalKey = factsKey(slot, node.workspaceId, node.tabId);
    const live = factsByKey.get(terminalKey);
    if (!visibleOnRunning(node, now) && !(live && live.state === "live")) continue;
    const key = `a:${slot}:${node.id}`;
    if (live) owned.set(terminalKey, key);
    const harness = node.harness ?? node.template ?? null;
    const agent = harness ? HARNESS[harness.toLowerCase()] ?? null : null;
    const label = node.labels.project?.trim().toLowerCase();
    const project = (label ? projectIds.get(`${slot}:slug:${label}`) : undefined) ?? (live ? projectOfFacts(live) : null);
    const status = live ? statusOf(live) : nodeStatus(node);
    const meta = live ? metaOf(live, input.now) : null;
    const target = { computer: slot, workspaceId: node.workspaceId, tabId: node.tabId };
    items.push({
      key, kind: agent ? "agent" : "terminal", computer: slot, title: node.name,
      ...(harness && harness !== "shell" ? { process: harness } : live ? { process: agentOf(live) === "shell" ? "" : agentOf(live) } : {}),
      agent, status,
      ...(meta ? { meta: meta.text, ...(meta.tone ? { metaTone: meta.tone } : {}) } : {}),
      // A node whose workspace has no live terminal here (ended, or not listed yet) sits in the computer's main space.
      space: spaceFor(key, slot, live ? derive(slot, node.workspaceId, live.projectId) : spaces.has(`${slot}:${node.workspaceId}`) ? `${slot}:${node.workspaceId}` : mainOf.get(slot) ?? derive(slot, "main", undefined)),
      project, folder: live ? displayPath(live.cwd) : null,
      parent: node.parentNodeId ? `a:${slot}:${node.parentNodeId}` : null,
      activeAt: time(node.lastProgressAt), pinned: node.pinned,
      selected: input.activeKey === terminalKey,
      ref: { type: "agent", slot, node, target: live ? target : null, name: node.name, ...(live?.revision !== undefined ? { revision: live.revision } : {}) } satisfies ItemRef,
    });
  }

  for (const facts of input.facts) {
    if (!slots.has(facts.computer) || owned.has(facts.key)) continue;
    const kind = agentOf(facts);
    const meta = metaOf(facts, input.now);
    items.push({
      key: facts.key, kind: "terminal", computer: facts.computer, title: facts.name,
      ...(kind !== "shell" ? { agent: kind, process: kind } : {}),
      status: statusOf(facts), meta: meta.text, ...(meta.tone ? { metaTone: meta.tone } : {}),
      space: spaceFor(facts.key, facts.computer, derive(facts.computer, facts.workspaceId, facts.projectId)),
      project: projectOfFacts(facts), folder: displayPath(facts.cwd), parent: null,
      activeAt: time(facts.changedAt), selected: input.activeKey === facts.key,
      ref: { type: "terminal", target: { computer: facts.computer, workspaceId: facts.workspaceId, tabId: facts.tabId }, name: facts.name, ...(facts.revision !== undefined ? { revision: facts.revision } : {}) } satisfies ItemRef,
    });
  }

  for (const row of input.chats) {
    const slot = row.computer;
    if (slot === null || !slots.has(slot)) continue;
    const project = row.project?.id && projects.some((candidate) => candidate.id === row.project!.id) ? row.project.id : null;
    // A chat sits in its project's space when that project has a workspace here, else the computer's main space.
    const gatewayProject = project?.slice(slot.length + 1);
    const projectSpace = [...spaces.values()].find((space) => space.computer === slot && gatewayProject && input.facts.some((facts) => facts.computer === slot && facts.projectId === gatewayProject && `${slot}:${facts.workspaceId}` === space.id));
    const main = mainOf.get(slot) ?? derive(slot, "main", undefined);
    items.push({
      key: row.id, kind: "chat", computer: slot, title: row.title, status: row.status,
      ...(row.meta ? { meta: row.meta } : {}), ...(row.metaTone ? { metaTone: row.metaTone } : {}),
      space: spaceFor(row.id, slot, projectSpace?.id ?? main), project, folder: null, parent: null, activeAt: null,
      ...(row.selected ? { selected: true } : {}),
      ref: { type: "chat", row } satisfies ItemRef,
    });
  }

  // ---- splits (open terminal tabs with 2+ panes) ---------------------------------------------
  const itemKeyOf = (target: PaneTarget) => {
    const key = factsKey(target.computer, target.workspaceId, target.tabId);
    return owned.get(key) ?? key;
  };
  const known = new Set(items.map((entry) => entry.key));
  const splits: SbSplit[] = [];
  for (const split of input.splits) {
    const panes = [...new Set(split.targets.map(itemKeyOf))].filter((key) => known.has(key));
    if (panes.length < 2) continue;
    const first = items.find((entry) => entry.key === panes[0]);
    splits.push({ key: `s:${split.shellTabId}`, computer: first?.computer ?? split.targets[0]!.computer, title: first?.title ?? "Split", panes, selected: split.active, ref: { type: "split", shellTabId: split.shellTabId } satisfies SplitRef });
  }

  const allSpaces = [
    ...[...spaces.values()].sort((a, b) => Number(mainOf.get(b.computer) === b.id) - Number(mainOf.get(a.computer) === a.id)),
    ...[...localSpaces.values()].map((space): SbSpace => ({ id: space.id, computer: space.computer, name: space.name, color: input.local.colors[space.id] ?? space.color, local: true })),
  ];
  const computers = input.computers.map((computer) => ({ slot: computer.slot, label: computer.label, kind: computer.kind, health: computer.health }));
  // Projects found only in folders appear while something runs in them; registered ones always.
  const used = new Set(items.map((entry) => entry.project));
  return {
    now: input.now,
    computers,
    spaces: allSpaces,
    projects: projects.filter((project) => !project.id.includes(":dir:") || used.has(project.id)),
    items,
    splits,
  };
}
