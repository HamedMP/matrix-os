import {
  SpaceId,
  type Computer,
  type ComputerId,
  type LiveSpace,
  type LiveTab,
  type LiveTerminal,
  type LiveWorld,
  type RemoteComputer,
  type Session,
  type Space,
} from "@mos/contracts";

import type { ComputersState } from "./port.ts";

const harnesses: Readonly<Record<string, string>> = {
  "claude-code": "Claude Code",
  claude: "Claude Code",
  codex: "Codex",
  opencode: "OpenCode",
  pi: "Pi",
  gemini: "Gemini",
  amp: "Amp",
  cursor: "Cursor",
};

export const harnessLabel = (harness: string) => harnesses[harness] ?? harness;

const tagOf = (computerId: ComputerId) => computerId.slice(4, 12);

export const liveSpaceId = (computerId: ComputerId, space: LiveSpace) =>
  SpaceId.parse(`spc_live-${tagOf(computerId)}-${space.id.slice(0, 48)}`);

export const isLiveSpaceId = (id: string) => id.startsWith("spc_live-");

const basename = (folder: string | null) => folder?.split("/").findLast(Boolean) ?? null;

export const spaceName = (space: LiveSpace) => space.name || basename(space.folder) || "Space";

export const terminalLabel = (terminal: LiveTerminal) =>
  terminal.name || terminal.title || basename(terminal.cwd) || terminal.address;

export const tabName = (tab: LiveTab, index: number, byAddress: ReadonlyMap<string, LiveTerminal>) => {
  if (tab.name) return tab.name;
  const [first] = tab.terminals.flatMap((address) => byAddress.get(address) ?? []);
  return first ? terminalLabel(first) : `Tab ${index + 1}`;
};

export const terminalsByAddress = (world: LiveWorld) =>
  new Map(world.terminals.map((terminal) => [terminal.address, terminal]));

export type TreeRow = { readonly terminal: LiveTerminal; readonly depth: number };

export const terminalTree = (tab: LiveTab, world: LiveWorld): TreeRow[] => {
  const byAddress = terminalsByAddress(world);
  const placed = new Set(world.spaces.flatMap((space) => space.tabs.flatMap((entry) => entry.terminals)));
  const children = new Map<string, LiveTerminal[]>();
  for (const terminal of world.terminals) {
    if (!terminal.parent) continue;
    if (placed.has(terminal.address) && !tab.terminals.includes(terminal.address)) continue;
    children.set(terminal.parent, [...(children.get(terminal.parent) ?? []), terminal]);
  }
  const rows: TreeRow[] = [];
  const seen = new Set<string>();
  const visit = (terminal: LiveTerminal, depth: number) => {
    if (seen.has(terminal.address) || rows.length >= 200 || depth > 8) return;
    seen.add(terminal.address);
    rows.push({ terminal, depth });
    for (const child of children.get(terminal.address) ?? []) visit(child, depth + 1);
  };
  const roots = tab.terminals.flatMap((address) => byAddress.get(address) ?? []);
  for (const terminal of roots.filter((entry) => !entry.parent || !tab.terminals.includes(entry.parent)))
    visit(terminal, 0);
  for (const terminal of roots) visit(terminal, 0);
  return rows;
};

export type LiveSpaceRef = {
  readonly computer: RemoteComputer;
  readonly world: LiveWorld;
  readonly space: LiveSpace;
  readonly id: SpaceId;
};

export const liveSpaces = (state: ComputersState): LiveSpaceRef[] =>
  state.computers.flatMap((computer) => {
    const world = state.live[computer.id]?.world;
    if (!world || world.state !== "ready") return [];
    return world.spaces.map((space) => ({ computer, world, space, id: liveSpaceId(computer.id, space) }));
  });

export const findLiveSpace = (state: ComputersState, id: string) =>
  liveSpaces(state).find((ref) => ref.id === id) ?? null;

const reachability = (state: ComputersState, id: ComputerId): Computer["reachability"] =>
  state.tunnels[id]?.state ?? "connecting";

export const remoteComputers = (state: ComputersState): Computer[] =>
  state.computers.map((computer) => ({
    id: computer.id,
    name: computer.name,
    connection: "ssh",
    reachability: reachability(state, computer.id),
    isThisComputer: false,
    icon: computer.icon ?? "server",
    ...(computer.color ? { color: computer.color } : {}),
  }));

const sessionsOf = (computer: RemoteComputer, world: LiveWorld, updatedAt: string): Session[] =>
  world.terminals.flatMap((terminal) => {
    if (!terminal.sessionId) return [];
    return [
      {
        id: terminal.sessionId,
        name: terminal.name,
        startedAt: terminal.startedAt,
        parentId:
          world.details?.[terminal.address]?.parentId ??
          world.terminals.find((entry) => entry.address === terminal.parent)?.sessionId ??
          null,
        childKind: world.details?.[terminal.address]?.childKind,
        computerId: computer.id,
        projectId: null,
        kind: terminal.agent ? "agent" : "terminal",
        title: terminalLabel(terminal).slice(0, 120),
        harness: terminal.agent ? harnessLabel(terminal.agent.harness).slice(0, 40) : null,
        accountId: null,
        branch: null,
        status: terminal.agent?.state ?? "idle",
        updatedAt,
      },
    ];
  });

export const liveAdditions = (state: ComputersState) => {
  const sessions: Session[] = [];
  const spaces: Space[] = [];
  for (const computer of state.computers) {
    const snapshot = state.live[computer.id];
    if (!snapshot || snapshot.world.state !== "ready") continue;
    sessions.push(...sessionsOf(computer, snapshot.world, snapshot.receivedAt));
    for (const space of snapshot.world.spaces) {
      const sessionIds = space.tabs
        .flatMap((tab) => terminalTree(tab, snapshot.world))
        .flatMap((row) => row.terminal.sessionId ?? [])
        .slice(0, 500);
      spaces.push({
        id: liveSpaceId(computer.id, space),
        name: spaceName(space).slice(0, 80),
        icon: "layers",
        color: "gray",
        projectIds: [],
        sessionIds: [...new Set(sessionIds)],
        startIn: space.folder ? { computerId: computer.id, path: space.folder } : null,
      });
    }
  }
  return { sessions, spaces, computers: remoteComputers(state) };
};
