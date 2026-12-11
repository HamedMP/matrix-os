import type { StudioStatusKind } from "../icon-map.js";
import { forestRow, sidebarTerminalKey } from "./sidebar-forest.js";
import { LOOSE_PROJECT_ID } from "./sidebar-items.js";
import type { SidebarComputerSource, SidebarTerminalSource } from "./sidebar-model.js";
import type { SidebarRow } from "./session-tree.js";
import { terminalDisplayLabel, terminalDisplayName } from "./terminal-display-name.js";

export interface StudioSidebarV1Tab {
  key: string;
  label: string;
  status: StudioStatusKind;
  rows: Extract<SidebarRow, { type: "session" }>[];
}

const urgency: Record<StudioStatusKind, number> = { "needs-you": 6, failed: 5, working: 4, idle: 3, done: 2, offline: 1, none: 0 };

export const mostUrgentTabStatus = (statuses: readonly (StudioStatusKind | undefined)[]): StudioStatusKind | undefined =>
  statuses.reduce<StudioStatusKind | undefined>((top, status) => status && (!top || urgency[status] > urgency[top]) ? status : top, undefined);

export function sidebarV1TerminalSpace(computerId: string, terminal: SidebarTerminalSource) {
  if (terminal.herdrSession && terminal.herdrSpaceId) {
    return { id: `herdr:${computerId}:${terminal.herdrSession}:${terminal.herdrSpaceId}`,
      label: terminal.workspaceTab?.workspaceName ?? terminal.herdrSpace ?? terminal.herdrSpaceId };
  }
  const { workspaceId, workspaceName } = terminal.workspaceTab ?? {};
  // An unnamed canonical Matrix workspace only provides addressing. Native workspace IDs are typed core facts.
  if (!workspaceId || (terminal.id.startsWith("tws_") && !workspaceName)) return null;
  return { id: `workspace:${JSON.stringify([computerId, workspaceId])}`, label: workspaceName || workspaceId };
}

export function sidebarV1Tabs(computer: SidebarComputerSource, userSpaceIds: ReadonlyMap<string, unknown>) {
  const loose = new Map<string, StudioSidebarV1Tab>();
  const native = new Map<string, { label: string; tabs: Map<string, StudioSidebarV1Tab> }>();
  const members = new Map<string, Map<string, StudioSidebarV1Tab>>();
  const projects = new Map(computer.projects.map(({ id, name }) => [id, name]));
  for (const terminal of computer.terminals) {
    const space = sidebarV1TerminalSpace(computer.id, terminal);
    const nativeTab = terminal.herdrSession ? terminal.herdrTabId : terminal.workspaceTab?.tabId;
    const key = JSON.stringify([computer.id, terminal.herdrSession ?? null, space?.id ?? null, nativeTab ?? terminal.id]);
    const typedName = terminal.workspaceTab?.tabName;
    const ownAddress = terminal.id.split("/").at(-1);
    const named = (value?: string | null) => {
      const label = terminalDisplayLabel(value);
      return label === terminal.id || label === ownAddress || label?.toLowerCase() === "unnamed terminal" ? undefined : label;
    };
    const listedTitle = named(terminal.title);
    const label = terminalDisplayName({
      tabName: named(typedName === undefined ? terminal.herdrTab : typedName),
      cwd: terminal.currentFolder ?? terminal.cwd,
      paneId: "",
    }) || named(terminal.agentSessionTitle) || (listedTitle?.toLowerCase() === "home" ? "" : listedTitle) || "";
    const row = forestRow({ kind: "terminal", key: sidebarTerminalKey(computer.id, terminal.id), computerId: computer.id,
      title: label || terminal.id, status: terminal.status, terminal: { ...terminal, title: label || terminal.id }, children: [],
    }, 0, {}, { looseProjectId: LOOSE_PROJECT_ID, projects });
    const add = (tabs: Map<string, StudioSidebarV1Tab>) => {
      const current = tabs.get(key);
      if (!current) tabs.set(key, { key, label, status: terminal.status, rows: [row] });
      else if (!current.rows.some(({ key: rowKey }) => rowKey === row.key)) {
        current.rows.push(row);
        current.status = mostUrgentTabStatus([current.status, terminal.status]) ?? current.status;
      }
    };
    const spaceIds = (terminal.spaceIds ?? (terminal.spaceId ? [terminal.spaceId] : [])).filter((id) => userSpaceIds.has(id));
    if (!space && spaceIds.length === 0) add(loose);
    if (space) {
      const current = native.get(space.id) ?? { label: space.label, tabs: new Map() };
      native.set(space.id, current);
      add(current.tabs);
    }
    for (const id of spaceIds) {
      const tabs = members.get(id) ?? new Map();
      members.set(id, tabs);
      add(tabs);
    }
  }
  return { loose, native, members };
}
