import type { AgentKind, AgentStatus } from "@matrix-os/studio-ui";
import type { ComputerHealth, ComputerKind } from "@/platform/computers";
import type { SidebarConfig } from "./config";
import type { SpaceColor } from "./spaces";

/**
 * The Studio sidebar, option A (Figma section 95): pure `buildSidebarModel(config, data, ui)` →
 * one flat list of rows the view virtualizes. No React, no fetches; the data adapter (data.ts)
 * turns terminals, agent nodes, chats, splits, projects and spaces into `SidebarData`.
 *
 * - Group by Space (default, 95.16): computers › their spaces, then "Projects · from repos"; under
 *   a divider the selected space's (or project's) rows; an "Idle 3d+" shelf at the bottom.
 * - Group by Computer / Project / Folder (95.1b): one tree of groups.
 * - In every grouping an agent holds its subagents and terminals, and a split terminal is one row
 *   holding its panes. A row appears once: a pane stays under its split; a child under its parent
 *   only when both are on the same computer; cycles and missing parents fall back to the top level.
 */

export type ScopeKind = "space" | "computer" | "project" | "folder";
export interface Scope { kind: ScopeKind; id: string }
export type StatusChip = "needs-you" | "working" | "failed" | "done";
export type ItemKind = "agent" | "terminal" | "chat";

export interface SbComputer { slot: string; label: string; kind: ComputerKind; health: ComputerHealth }
export interface SbSpace {
  /** `${computer}:${key}`: a terminal workspace id for derived spaces, `us_…` for the person's own. */
  id: string;
  computer: string;
  name: string;
  color: SpaceColor;
  /** The repo a derived project space is bound to ("matrix-os"). */
  repo?: string;
  behind?: number;
  /** Made by the person on this device (no backend yet). */
  local: boolean;
}
export interface SbProject { id: string; computer: string; name: string; letter: string; behind?: number }
export interface SbItem {
  key: string;
  kind: ItemKind;
  computer: string | null;
  title: string;
  /** What runs in it, shown grey after the title: "claude", "bun", "zsh". */
  process?: string;
  /** Agent mark for the row icon; absent for a plain terminal (>_) or a chat. */
  agent?: AgentKind | null;
  status: AgentStatus;
  meta?: string;
  metaTone?: "faint" | "needs-you" | "failed" | "working";
  space: string | null;
  project: string | null;
  /** Display folder ("~/projects/matrix-os"); null for chats. */
  folder: string | null;
  /** The agent (item key) this row belongs to. */
  parent: string | null;
  /** Last activity (ms), for "Idle 3d+". */
  activeAt: number | null;
  pinned?: boolean;
  selected?: boolean;
  /** Opaque to the model: what the view needs to open, rename or close the row. */
  ref?: unknown;
}
export interface SbSplit { key: string; computer: string; title: string; panes: string[]; selected?: boolean; ref?: unknown }
export interface SidebarData {
  computers: SbComputer[];
  spaces: SbSpace[];
  projects: SbProject[];
  items: SbItem[];
  splits: SbSplit[];
  now: number;
}

export interface SidebarUi {
  query: string;
  chips: StatusChip[];
  selection: Scope | null;
  /** Open state of a collapsible row (computers, agents, splits, groups, shelves), with its default. */
  isOpen(key: string, fallback: boolean): boolean;
}

export interface Rollup { needsYou: number; failed: number; working: number }
export type GroupIcon = "computer" | "project" | "folder" | "chats" | "space" | "status" | "none";
export type StatusBucket = "needs-you" | "working" | "idle" | "done";
export const BUCKETS: readonly { id: StatusBucket; label: string }[] = [
  { id: "needs-you", label: "Needs you" },
  { id: "working", label: "Running" },
  { id: "idle", label: "Idle" },
  { id: "done", label: "Done" },
];
/** Failed counts as Needs you (97.6); offline reads as Idle. */
export function bucketOf(status: AgentStatus): StatusBucket {
  if (status === "needs-you" || status === "failed") return "needs-you";
  if (status === "working") return "working";
  if (status === "done") return "done";
  return "idle";
}

interface TreeBits { depth: number; offset: number; guides: boolean[]; last: boolean }

export type SidebarRow =
  | { type: "head"; key: string; label: string; count?: number; note?: string; action: "new-space" | "history" | "none" }
  | { type: "computer"; key: string; computer: SbComputer; open: boolean; rollup: Rollup; spaces: number }
  | { type: "space"; key: string; space: SbSpace; selected: boolean; badge: number; count: number }
  | { type: "sub"; key: string; label: string; computer: string }
  | { type: "project"; key: string; project: SbProject; selected: boolean; count: number }
  | { type: "divider"; key: string }
  /** `quiet`: the open group's status subheaders carry the counts, so the header shows none (97.2). */
  | { type: "group"; key: string; label: string; icon: GroupIcon; meta?: string; color?: SpaceColor; letter?: string; bucket?: StatusBucket; open: boolean; count: number; scope?: Scope; quiet?: true }
  | { type: "status"; key: string; status: StatusBucket; label: string; count: number; offset: number }
  | ({ type: "item"; key: string; item: SbItem; expandable: boolean; open: boolean; tag?: SbSpace; chip?: string } & TreeBits)
  | ({ type: "split"; key: string; split: SbSplit; status: AgentStatus; count: number; open: boolean } & TreeBits)
  | ({ type: "pane"; key: string; item: SbItem } & TreeBits)
  | { type: "more"; key: string; label: string; open: boolean }
  | { type: "idle"; key: string; count: number; open: boolean; keys: string[]; offset: number }
  | { type: "empty"; key: string; label: string };

/** Row pitch including the 1px gap between rows (Figma 95.16: rows 28, computers 30, caption 22, divider 9). */
export function rowHeight(row: Pick<SidebarRow, "type">): number {
  switch (row.type) {
    case "computer": return 31;
    case "sub": return 23;
    case "divider": return 10;
    case "status": return 25;
    default: return 29;
  }
}

const DAY_MS = 86_400_000;
const STATUS_ORDER: readonly AgentStatus[] = ["needs-you", "failed", "working", "done", "idle", "offline"];

/** The most urgent status of several (a split shows its busiest pane). */
export function worstStatus(statuses: readonly AgentStatus[]): AgentStatus {
  let best = STATUS_ORDER.length - 1;
  for (const status of statuses) best = Math.min(best, STATUS_ORDER.indexOf(status));
  return STATUS_ORDER[best] ?? "idle";
}

const attention = (status: AgentStatus): boolean => status === "needs-you" || status === "working" || status === "failed";

// ---- scope ------------------------------------------------------------------------------------

/** Splits a folder scope id `${computer}:${folder}`. */
function folderScope(id: string): { computer: string; folder: string } {
  const at = id.indexOf(":");
  return { computer: id.slice(0, at), folder: id.slice(at + 1) };
}

export function inScope(item: SbItem, scope: Scope): boolean {
  switch (scope.kind) {
    case "space": return item.space === scope.id;
    case "computer": return item.computer === scope.id;
    case "project": return item.project === scope.id;
    case "folder": {
      const { computer, folder } = folderScope(scope.id);
      return item.computer === computer && item.folder === folder;
    }
  }
}

/** The rows a scoped tab shows (95.12): only that space's, computer's, project's or folder's. */
export function scopeItems(data: SidebarData, scope: Scope): SbItem[] {
  return data.items.filter((item) => inScope(item, scope));
}

// ---- forest -----------------------------------------------------------------------------------

type Node =
  | { type: "item"; item: SbItem; children: Node[]; index: number }
  | { type: "split"; split: SbSplit; panes: SbItem[]; index: number };

const nodeStatus = (node: Node): AgentStatus => (node.type === "item" ? node.item.status : worstStatus(node.panes.map((pane) => pane.status)));
const nodeSelected = (node: Node): boolean => (node.type === "item" ? Boolean(node.item.selected) : Boolean(node.split.selected) || node.panes.some((pane) => pane.selected));

function rank(node: Node): number {
  if (node.type === "split") return 1;
  if (node.item.kind === "chat") return 3;
  return node.children.length ? 0 : 2;
}

/** Builds the agent/split forest for a set of items (in data order). */
function forest(items: readonly SbItem[], splits: readonly SbSplit[], order: ReadonlyMap<string, number>): Node[] {
  const byKey = new Map(items.map((entry) => [entry.key, entry]));
  const consumed = new Set<string>();
  const roots: Node[] = [];
  for (const split of splits) {
    const panes = split.panes.map((key) => byKey.get(key)).filter((pane): pane is SbItem => pane !== undefined && !consumed.has(pane.key));
    if (panes.length === 0) continue;
    for (const pane of panes) consumed.add(pane.key);
    roots.push({ type: "split", split, panes, index: Math.min(...panes.map((pane) => order.get(pane.key) ?? 0)) });
  }
  const rest = items.filter((entry) => !consumed.has(entry.key));
  const restKeys = new Set(rest.map((entry) => entry.key));
  const parentOf = new Map<string, string>();
  for (const entry of rest) {
    const parent = entry.parent ? byKey.get(entry.parent) : undefined;
    if (parent && restKeys.has(parent.key) && parent.computer === entry.computer && parent.key !== entry.key) parentOf.set(entry.key, parent.key);
  }
  // A cycle (a → b → a) puts every member back at the top level.
  for (const entry of rest) {
    const seen = new Set<string>([entry.key]);
    let at = parentOf.get(entry.key);
    while (at) {
      if (seen.has(at)) { for (const key of seen) parentOf.delete(key); break; }
      seen.add(at);
      at = parentOf.get(at);
    }
  }
  const nodes = new Map<string, Node & { type: "item" }>(rest.map((entry) => [entry.key, { type: "item", item: entry, children: [], index: order.get(entry.key) ?? 0 }]));
  for (const entry of rest) {
    const node = nodes.get(entry.key)!;
    const parent = parentOf.get(entry.key);
    if (parent) nodes.get(parent)!.children.push(node);
    else roots.push(node);
  }
  for (const node of nodes.values()) node.children.sort((a, b) => a.index - b.index);
  return roots.sort((a, b) => rank(a) - rank(b) || a.index - b.index);
}

type Decorate = { tag: ((item: SbItem) => SbSpace | undefined) | null; chip?: ((item: SbItem) => string | undefined) | null };

function flatten(nodes: readonly Node[], bits: { depth: number; offset: number; guides: boolean[] }, ui: SidebarUi, decorate: Decorate | Decorate["tag"], out: SidebarRow[]): void {
  const { tag, chip } = typeof decorate === "function" || decorate === null ? { tag: decorate, chip: null } : decorate;
  nodes.forEach((node, index) => {
    const last = index === nodes.length - 1;
    const childGuides = bits.depth >= 1 ? [...bits.guides, !last] : [];
    const tree = { depth: bits.depth, offset: bits.offset, guides: bits.guides, last };
    if (node.type === "split") {
      const key = `split:${node.split.key}`;
      const open = ui.isOpen(key, true);
      out.push({ type: "split", key, split: node.split, status: nodeStatus(node), count: node.panes.length, open, ...tree });
      if (open) {
        node.panes.forEach((pane, paneIndex) => {
          out.push({ type: "pane", key: `pane:${pane.key}`, item: pane, depth: bits.depth + 1, offset: bits.offset, guides: childGuides, last: paneIndex === node.panes.length - 1 });
        });
      }
      return;
    }
    const key = `item:${node.item.key}`;
    const expandable = node.children.length > 0;
    const open = expandable && ui.isOpen(key, true);
    const space = tag?.(node.item);
    const label = chip?.(node.item);
    out.push({ type: "item", key, item: node.item, expandable, open, ...(space ? { tag: space } : {}), ...(label ? { chip: label } : {}), ...tree });
    if (open) flatten(node.children, { depth: bits.depth + 1, offset: bits.offset, guides: childGuides }, ui, { tag, chip }, out);
  });
}

function isIdle(node: Node, config: SidebarConfig, now: number): boolean {
  if (!config.idle.enabled || node.type !== "item" || node.children.length) return false;
  const { item } = node;
  return item.kind === "terminal" && item.status === "idle" && !item.pinned && !item.selected
    && item.activeAt !== null && now - item.activeAt >= config.idle.days * DAY_MS;
}

interface ListOptions {
  /** Collapse-key namespace of this list ("list", a group key). */
  scope: string;
  /** Name in "N more in <name>". */
  name: string;
  offset: number;
  tag: ((item: SbItem) => SbSpace | undefined) | null;
  /** Searching: no idle shelf, no cap (every hit shows). */
  searching: boolean;
  /** 97.2 "Then by: Status": Needs you · Running · Idle · Done subheaders. */
  thenBy?: boolean;
  /** The computer chip a row shows when the list spans computers ("Main", "build"). */
  chip?: ((item: SbItem) => string | undefined) | null;
}

/** One list (a space, a project, a group, a scoped tab): forest, cap, shelf. Exported for the scoped tab. */
export function listRows(config: SidebarConfig, data: Pick<SidebarData, "splits" | "now">, items: readonly SbItem[], ui: SidebarUi, options: ListOptions, idleOut?: Node[]): SidebarRow[] {
  const order = new Map(items.map((entry, index) => [entry.key, index]));
  let roots = forest(items, data.splits, order);
  const out: SidebarRow[] = [];
  let idle: Node[] = [];
  if (!options.searching) {
    idle = roots.filter((node) => isIdle(node, config, data.now));
    if (idle.length) roots = roots.filter((node) => !idle.includes(node));
  }
  const moreKey = `more:${options.scope}`;
  const expanded = ui.isOpen(moreKey, false);
  let shown = roots;
  let hidden = 0;
  if (!options.searching && roots.length > config.rowLimit + 1 && !expanded) {
    shown = roots.filter((node, index) => index < config.rowLimit || attention(nodeStatus(node)) || nodeSelected(node));
    hidden = roots.length - shown.length;
  }
  const decorate: Decorate = { tag: options.tag, chip: options.chip ?? null };
  if (options.thenBy) {
    // Each root sits under its own state; its subagents and panes stay with it.
    for (const bucket of BUCKETS) {
      const members = shown.filter((node) => bucketOf(nodeStatus(node)) === bucket.id);
      if (!members.length) continue;
      out.push({ type: "status", key: `status:${options.scope}:${bucket.id}`, status: bucket.id, label: bucket.label, count: members.length, offset: options.offset });
      flatten(members, { depth: 0, offset: options.offset, guides: [] }, ui, decorate, out);
    }
  } else {
    flatten(shown, { depth: 0, offset: options.offset, guides: [] }, ui, decorate, out);
  }
  if (hidden > 0) out.push({ type: "more", key: moreKey, label: `${hidden} more in ${options.name}`, open: false });
  else if (expanded && roots.length > config.rowLimit + 1) out.push({ type: "more", key: moreKey, label: "Show less", open: true });
  if (idleOut) idleOut.push(...idle);
  else if (idle.length) pushIdle(out, idle, `idle:${options.scope}`, options.offset, ui, decorate);
  return out;
}

function pushIdle(out: SidebarRow[], idle: readonly Node[], key: string, offset: number, ui: SidebarUi, tag: Decorate | ListOptions["tag"]): void {
  if (!idle.length) return;
  const open = ui.isOpen(key, false);
  out.push({ type: "idle", key, count: idle.length, open, offset, keys: idle.map((node) => (node.type === "item" ? node.item.key : node.split.key)) });
  if (open) flatten(idle, { depth: 0, offset, guides: [] }, ui, tag, out);
}

// ---- matching ---------------------------------------------------------------------------------

function matcher(ui: SidebarUi): ((item: SbItem) => boolean) | null {
  const query = ui.query.trim().toLowerCase();
  if (!query && ui.chips.length === 0) return null;
  return (item) => {
    if (ui.chips.length && !ui.chips.includes(item.status as StatusChip)) return false;
    if (!query) return true;
    return [item.title, item.process ?? "", item.folder ?? "", item.key].some((text) => text.toLowerCase().includes(query));
  };
}

/** Matches plus their ancestors (so a hit keeps its place under its agent), in data order. */
function withAncestors(all: readonly SbItem[], hits: ReadonlySet<string>): SbItem[] {
  const byKey = new Map(all.map((entry) => [entry.key, entry]));
  const keep = new Set(hits);
  for (const key of hits) {
    let at = byKey.get(key)?.parent ?? null;
    let guard = 0;
    while (at && byKey.has(at) && !keep.has(at) && guard++ < 32) {
      keep.add(at);
      at = byKey.get(at)?.parent ?? null;
    }
  }
  return all.filter((entry) => keep.has(entry.key));
}

// ---- the model --------------------------------------------------------------------------------

function rollupOf(items: readonly SbItem[]): Rollup {
  const rollup: Rollup = { needsYou: 0, failed: 0, working: 0 };
  for (const entry of items) {
    if (entry.status === "needs-you") rollup.needsYou += 1;
    else if (entry.status === "failed") rollup.failed += 1;
    else if (entry.status === "working") rollup.working += 1;
  }
  return rollup;
}

function countBy(items: readonly SbItem[], key: (item: SbItem) => string | null): Map<string, SbItem[]> {
  const map = new Map<string, SbItem[]>();
  for (const entry of items) {
    const id = key(entry);
    if (id === null) continue;
    const list = map.get(id);
    if (list) list.push(entry);
    else map.set(id, [entry]);
  }
  return map;
}

/** The scope the list shows: the saved one if it still exists, else the open row's space, else the first busy space. */
export function resolveSelection(data: SidebarData, selection: Scope | null): Scope | null {
  if (selection?.kind === "space" && data.spaces.some((space) => space.id === selection.id)) return selection;
  if (selection?.kind === "project" && data.projects.some((project) => project.id === selection.id)) return selection;
  const open = data.items.find((entry) => entry.selected && entry.space && data.spaces.some((space) => space.id === entry.space));
  if (open?.space) return { kind: "space", id: open.space };
  const busy = data.spaces.find((space) => data.items.some((entry) => entry.space === space.id));
  const first = busy ?? data.spaces[0];
  return first ? { kind: "space", id: first.id } : null;
}

export function buildSidebarModel(config: SidebarConfig, data: SidebarData, ui: SidebarUi): SidebarRow[] {
  const computers = new Set(data.computers.map((computer) => computer.slot));
  const items = data.items.filter((entry) => entry.computer === null || computers.has(entry.computer));
  const match = matcher(ui);
  const visible = match ? withAncestors(items, new Set(items.filter(match).map((entry) => entry.key))) : items;
  const hitCount = match ? items.filter(match).length : items.length;
  if (config.layout === "lenses" || config.groupBy !== "space") return groupedRows(config, data, items, visible, ui, Boolean(match));

  const out: SidebarRow[] = [];
  const bySpace = countBy(items, (entry) => entry.space);
  const byProject = countBy(items, (entry) => entry.project);
  const byComputer = countBy(items, (entry) => entry.computer);
  const selection = resolveSelection(data, ui.selection);
  const showScopes = config.sections.find((section) => section.id === "scopes")?.visible !== false;
  const showList = config.sections.find((section) => section.id === "list")?.visible !== false;

  if (showScopes) {
    out.push({ type: "head", key: "head:scopes", label: config.showProjects ? "Spaces & projects" : "Spaces", action: "new-space" });
    for (const computer of data.computers) {
      const key = `computer:${computer.slot}`;
      const spaces = data.spaces.filter((space) => space.computer === computer.slot);
      const projects = config.showProjects ? data.projects.filter((project) => project.computer === computer.slot) : [];
      const open = ui.isOpen(key, computer.health !== "offline");
      out.push({ type: "computer", key, computer, open, rollup: rollupOf(byComputer.get(computer.slot) ?? []), spaces: spaces.length });
      if (!open) continue;
      for (const space of spaces) {
        const inSpace = bySpace.get(space.id) ?? [];
        const selected = selection?.kind === "space" && selection.id === space.id;
        const roll = rollupOf(inSpace);
        out.push({ type: "space", key: `space:${space.id}`, space, selected, badge: selected ? 0 : roll.needsYou + roll.failed, count: inSpace.length });
      }
      if (projects.length) {
        out.push({ type: "sub", key: `sub:${computer.slot}`, label: "Projects · from repos", computer: computer.slot });
        for (const project of projects) {
          out.push({ type: "project", key: `project:${project.id}`, project, selected: selection?.kind === "project" && selection.id === project.id, count: byProject.get(project.id)?.length ?? 0 });
        }
      }
    }
  }
  if (!showList) return out;
  if (showScopes) out.push({ type: "divider", key: "divider" });

  if (match) {
    out.push({ type: "head", key: "head:list", label: "Results", count: hitCount, note: `of ${items.length}`, action: "none" });
    const spaceOrder = [...data.spaces.map((space) => space.id)];
    const groups = countBy(visible, (entry) => entry.space ?? "none");
    for (const id of [...spaceOrder, "none"]) {
      const members = groups.get(id);
      if (!members?.length) continue;
      const space = data.spaces.find((candidate) => candidate.id === id);
      const computer = data.computers.find((candidate) => candidate.slot === space?.computer);
      const key = `group:space:${id}`;
      const open = ui.isOpen(key, true);
      out.push({ type: "group", key, label: space?.name ?? "No space", icon: "space", ...(space ? { color: space.color } : {}), ...(computer ? { meta: computer.label } : {}), open, count: members.length, ...(space ? { scope: { kind: "space" as const, id } } : {}) });
      if (open) out.push(...listRows(config, data, members, ui, { scope: key, name: space?.name ?? "this space", offset: 1, tag: null, searching: true }));
    }
    if (hitCount === 0) out.push({ type: "empty", key: "empty:results", label: "Nothing matches" });
    return out;
  }

  if (!selection) {
    out.push({ type: "head", key: "head:list", label: "No spaces yet", action: "none" });
    out.push({ type: "empty", key: "empty:list", label: "Start a terminal or an agent to fill a space." });
    return out;
  }
  const spaces = new Map(data.spaces.map((space) => [space.id, space]));
  if (selection.kind === "project") {
    const project = data.projects.find((candidate) => candidate.id === selection.id)!;
    const members = byProject.get(project.id) ?? [];
    out.push({ type: "head", key: "head:list", label: `In ${project.name}`, count: members.length, note: "all spaces", action: "history" });
    out.push(...listRows(config, data, members, ui, { scope: "list", name: project.name, offset: 0, tag: (entry) => (entry.space ? spaces.get(entry.space) : undefined), searching: false }));
    if (!members.length) out.push({ type: "empty", key: "empty:list", label: "Nothing runs in this repo yet." });
    return out;
  }
  const space = spaces.get(selection.id)!;
  const members = bySpace.get(space.id) ?? [];
  out.push({ type: "head", key: "head:list", label: `In ${space.name}`, count: members.length, action: "history" });
  out.push(...listRows(config, data, members, ui, { scope: "list", name: space.name, offset: 0, tag: null, searching: false }));
  if (!members.length) out.push({ type: "empty", key: "empty:list", label: "Nothing in this space yet." });
  return out;
}

/** Group by Computer / Project / Folder (95.1b): groups at the top, each holding its tree. */
function groupedRows(config: SidebarConfig, data: SidebarData, all: readonly SbItem[], visible: readonly SbItem[], ui: SidebarUi, searching: boolean): SidebarRow[] {
  type Group = { key: string; label: string; icon: GroupIcon; meta?: string; letter?: string; color?: SpaceColor; bucket?: StatusBucket; scope?: Scope; members: SbItem[] };
  const groups: Group[] = [];
  const labelOf = (slot: string | null) => data.computers.find((computer) => computer.slot === slot)?.label;
  // A split goes with its first pane, so its panes never scatter over groups.
  const firstPane = new Map<string, string>();
  for (const split of data.splits) for (const pane of split.panes) firstPane.set(pane, split.panes[0]!);
  const byKey = new Map(all.map((entry) => [entry.key, entry]));
  const anchor = (entry: SbItem): SbItem => byKey.get(firstPane.get(entry.key) ?? entry.key) ?? entry;

  // A header names its computer only when another group has the same name ("main" on two computers);
  // otherwise it stays quiet, as in 97.2.
  const named = (list: readonly { name: string }[]) => {
    const counts = new Map<string, number>();
    for (const entry of list) counts.set(entry.name.toLowerCase(), (counts.get(entry.name.toLowerCase()) ?? 0) + 1);
    return (name: string, slot: string | null) => ((counts.get(name.toLowerCase()) ?? 0) > 1 ? labelOf(slot) : undefined);
  };

  if (config.groupBy === "space") {
    // 97.2 Space lens: each space (any computer), then Unsorted.
    const where = named(data.spaces);
    for (const space of data.spaces) {
      const meta = where(space.name, space.computer);
      groups.push({ key: `group:space:${space.id}`, label: space.name, icon: "space", color: space.color, ...(meta ? { meta } : {}), scope: { kind: "space", id: space.id }, members: visible.filter((entry) => anchor(entry).space === space.id) });
    }
    groups.push({ key: "group:space:none", label: "Unsorted", icon: "none", members: visible.filter((entry) => !anchor(entry).space || !data.spaces.some((space) => space.id === anchor(entry).space)) });
  } else if (config.groupBy === "status") {
    // 97.6 Status lens: the lens is the state, so there is no "then by".
    for (const bucket of BUCKETS) {
      groups.push({ key: `group:status:${bucket.id}`, label: bucket.label, icon: "status", bucket: bucket.id, members: visible.filter((entry) => bucketOf(entry.status) === bucket.id) });
    }
  } else if (config.groupBy === "computer") {
    for (const computer of data.computers) {
      groups.push({ key: `group:computer:${computer.slot}`, label: computer.label, icon: "computer", scope: { kind: "computer", id: computer.slot }, members: visible.filter((entry) => anchor(entry).computer === computer.slot) });
    }
  } else if (config.groupBy === "project") {
    const where = named(data.projects);
    for (const project of data.projects) {
      const meta = where(project.name, project.computer);
      groups.push({ key: `group:project:${project.id}`, label: project.name, icon: "project", letter: project.letter, ...(meta ? { meta } : {}), scope: { kind: "project", id: project.id }, members: visible.filter((entry) => anchor(entry).project === project.id) });
    }
    groups.push({ key: "group:project:none", label: "Unsorted", icon: "none", members: visible.filter((entry) => !anchor(entry).project || !data.projects.some((project) => project.id === anchor(entry).project)) });
  } else {
    const folders = new Map<string, Group>();
    const chats: Group = { key: "group:folder:chats", label: "Chats", icon: "chats", members: [] };
    for (const entry of visible) {
      const at = anchor(entry);
      if (at.folder === null) { chats.members.push(entry); continue; }
      let group = folders.get(at.folder);
      if (!group) {
        group = { key: `group:folder:${at.folder}`, label: at.folder, icon: "folder", members: [] };
        folders.set(at.folder, group);
      }
      group.members.push(entry);
      const computers = new Set(group.members.map((member) => member.computer));
      if (computers.size === 1 && at.computer) {
        group.scope = { kind: "folder", id: `${at.computer}:${at.folder}` };
        const label = labelOf(at.computer);
        if (label) group.meta = label;
        else delete group.meta;
      } else {
        delete group.scope;
        delete group.meta;
      }
    }
    groups.push(...folders.values(), chats);
  }

  // 97.2 "Live" (lenses), or the switcher's home in 95.1b groupings, so Space is one click away.
  const lenses = config.layout === "lenses";
  const out: SidebarRow[] = [{ type: "head", key: "head:list", label: searching ? "Results" : lenses ? "Live" : `Grouped by ${config.groupBy}`, ...(searching ? { count: visible.length, note: `of ${all.length}` } : {}), action: "none" }];
  const idle: Node[] = [];
  const thenBy = config.thenBy === "status" && config.groupBy !== "status" && !searching;
  // A row names its computer when the list spans computers, except where the group already says it.
  const short = (slot: string | null) => {
    const label = data.computers.find((computer) => computer.slot === slot)?.label;
    if (!label) return undefined;
    return /^this mac$/i.test(label) ? "Mac" : label.replace(/\s+computer$/i, "").split(/[\s-]+/)[0]!.slice(0, 10);
  };
  const chip = data.computers.length > 1 && config.groupBy !== "computer" ? (item: SbItem) => short(item.computer) : null;
  for (const group of groups) {
    if (!group.members.length) continue;
    const open = ui.isOpen(group.key, true);
    out.push({
      type: "group", key: group.key, label: group.label, icon: group.icon, open, count: group.members.length,
      ...(group.meta ? { meta: group.meta } : {}), ...(group.letter ? { letter: group.letter } : {}), ...(group.scope ? { scope: group.scope } : {}),
      ...(group.color ? { color: group.color } : {}), ...(group.bucket ? { bucket: group.bucket } : {}),
      ...(thenBy && open ? { quiet: true as const } : {}),
    });
    // 97.2: rows name their computer only when the group spans more than one.
    const spans = new Set(group.members.map((entry) => entry.computer)).size > 1;
    const rows = listRows(config, data, group.members, ui, { scope: group.key, name: group.label, offset: 1, tag: null, searching, thenBy, chip: spans ? chip : null }, idle);
    if (open) out.push(...rows);
  }
  pushIdle(out, idle, "idle:list", 0, ui, { tag: null, chip });
  if (searching && !visible.length) out.push({ type: "empty", key: "empty:results", label: "Nothing matches" });
  if (!searching && !all.length) out.push({ type: "empty", key: "empty:list", label: "No terminals, agents or chats yet." });
  return out;
}
