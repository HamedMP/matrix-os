import { TerminalRefSchema } from "@matrix-os/contracts";
import { identifyAgent } from "@matrix-os/contracts/terminal-agent-status";
import type { StudioStatusKind } from "../icon-map.js";
import type { SidebarThenBy } from "./sidebar-config.js";
import type { ForestItem, SidebarWorkspaceTab } from "./sidebar-forest.js";
import { expandedFor, pushBody, type Builder, type Ctx, type Item } from "./sidebar-items.js";

export type WorkspaceItem = Extract<Item, { kind: "node" }>;

function name(value?: string | null): string | undefined {
  return value?.trim() || undefined;
}

function folderName(value?: string | null): string | undefined {
  if (value === "" || value === "~") return "Home";
  return name(value)?.split("/").filter(Boolean).at(-1);
}

/** The trusted display-name chain. Raw terminal and prompt titles are intentionally absent. */
export function workspaceTerminalTitle(tabName?: string | null, agentSessionTitle?: string | null, folder?: string | null): string {
  return name(tabName) ?? name(agentSessionTitle) ?? folderName(folder) ?? "Terminal";
}

function canonicalLocation(id: string | undefined): SidebarWorkspaceTab | undefined {
  if (!id?.startsWith("tws_")) return undefined;
  const [workspaceId, tabId, extra] = id.split(":");
  if (extra !== undefined) return undefined;
  const result = TerminalRefSchema.safeParse({ workspaceId, tabId });
  return result.success ? result.data : undefined;
}

function location(node: ForestItem): SidebarWorkspaceTab {
  const terminal = node.anchor;
  if (terminal?.workspaceTab) return terminal.workspaceTab;
  const herdr = node.herdr;
  const session = herdr?.session ?? terminal?.herdrSession;
  if (session) {
    const space = herdr?.spaceId ?? terminal?.herdrSpaceId;
    const tab = herdr?.tabId ?? terminal?.herdrTabId;
    return {
      workspaceId: space ? JSON.stringify(["herdr", session, space]) : null,
      workspaceName: herdr?.spaceName ?? terminal?.herdrSpace,
      tabId: tab ? JSON.stringify(["herdr", session, tab]) : null,
      tabName: herdr?.tabName ?? terminal?.herdrTab,
    };
  }
  return canonicalLocation(terminal?.id ?? node.node?.terminalId ?? undefined) ?? {};
}

export function workspaceLabel(item: WorkspaceItem): string {
  const { workspaceId, workspaceName } = location(item.node);
  if (!workspaceId) return "";
  const project = item.computer.projects.find(({ id }) => id === item.node.anchor?.projectId);
  return name(workspaceName) ?? project?.name ?? "Workspace";
}

const STATUS_PRIORITY: readonly StudioStatusKind[] = ["needs-you", "failed", "working", "done", "idle"];

function tabStatus(nodes: readonly ForestItem[], own: StudioStatusKind): StudioStatusKind {
  return STATUS_PRIORITY.find((status) => status === own || nodes.some((node) => node.status === status)) ?? own;
}

/** Only typed labels enter the workspace tree. The old summary title can contain OSC and stays out. */
export function workspacePresentation(node: ForestItem): ForestItem {
  const terminal = node.terminal;
  const tab = location(node);
  const title = workspaceTerminalTitle(tab.tabName, name(terminal?.agentSessionTitle) ?? node.node?.title,
    terminal?.currentFolder ?? terminal?.cwd ?? node.herdr?.cwd);
  const process = terminal?.process ?? node.herdr?.process;
  const labelAgent = terminal?.agent ?? node.herdr?.agent ?? node.node?.harness;
  const agent = terminal?.foregroundAgent !== undefined ? identifyAgent(terminal.foregroundAgent)
    : node.herdr?.agent ? identifyAgent(node.herdr.agent)
    : identifyAgent(process || labelAgent);
  const children = node.children.map(workspacePresentation);
  const status = node.kind === "split" ? tabStatus(children, node.status) : node.status;
  return {
    ...node, title, status, children,
    ...(node.node ? { node: { ...node.node, harness: agent } } : {}),
    ...(terminal ? { terminal: { ...terminal, title, status, agent } } : {}),
    ...(node.herdr ? { herdr: { ...node.herdr, title, agent } } : {}),
  };
}

function tabItems(items: readonly WorkspaceItem[], parentKey: string): WorkspaceItem[] {
  const tabs = new Map<string, WorkspaceItem[]>();
  for (const item of items) {
    const id = location(item.node).tabId;
    if (!id) continue;
    const tab = tabs.get(id) ?? [];
    tab.push(item);
    tabs.set(id, tab);
  }
  return items.flatMap<WorkspaceItem>((item) => {
    const id = location(item.node).tabId;
    const tab = id ? tabs.get(id) : undefined;
    if (!tab || tab.length < 2) return [item];
    if (tab[0] !== item) return [];
    const key = `tab:${JSON.stringify([parentKey, id])}`;
    const children = tab.map(({ node }) => node);
    const named = tab.find(({ node }) => name(location(node).tabName));
    const title = named?.title ?? item.title;
    const status = tabStatus(children, item.status);
    const terminal = { id: key, title, status, agent: item.node.terminal?.agent ?? item.node.herdr?.agent };
    return [{ ...item, key, title, status, node: { kind: "tab", key, title, status, computerId: item.computer.id, terminal, children } }];
  });
}

/** One computer's verified spaces. Terminals with an unknown space stay directly under their computer. */
export function pushWorkspaces(ctx: Ctx, b: Builder, computerKey: string, items: readonly WorkspaceItem[], then: SidebarThenBy): boolean {
  const groups = new Map<string, { label: string; items: WorkspaceItem[] }>();
  const loose: WorkspaceItem[] = [];
  for (const item of items) {
    const { workspaceId } = location(item.node);
    if (!workspaceId) { loose.push(item); continue; }
    const group = groups.get(workspaceId) ?? { label: workspaceLabel(item), items: [] };
    group.items.push(item);
    groups.set(workspaceId, group);
  }
  const options = { chips: false, then };
  for (const [id, group] of groups) {
    const key = `g:workspace:${JSON.stringify([computerKey, id])}`;
    const expanded = expandedFor(ctx, key, false);
    if (!b.push({ type: "group", key, depth: 1, group: "workspace", label: group.label, collapsible: true, expanded })) return false;
    if (expanded && !pushBody(ctx, b, tabItems(group.items, key), 2, key, options)) return false;
  }
  return pushBody(ctx, b, tabItems(loose, computerKey), 1, computerKey, options);
}
