import { terminalLabel, type ComputersState } from "@mos/client";
import type { LiveTerminal, LiveWorld, SessionId, TerminalFacts } from "@mos/contracts";

export type ChildKind = "agent" | "shell" | "process";
type Detail = {
  readonly turn: number;
  readonly program: string | null;
  readonly childKind: ChildKind;
  readonly parentId: SessionId | null;
};

type Snapshot = LiveWorld & {
  readonly details?: Readonly<Record<string, Detail>>;
  readonly hiddenFinished?: number;
};

export const liveDetail = (world: Snapshot, terminal: LiveTerminal) => {
  const reported = world.details?.[terminal.address];
  const turn = reported?.turn ?? Number(/^Turn (\d+)/u.exec(terminal.agent?.detail ?? "")?.[1] ?? 0);
  const title = terminal.title ?? "";
  const childKind =
    reported?.childKind ??
    (terminal.agent
      ? "agent"
      : /^(node|bun|python3?|ruby|cargo|pnpm|deno|go|make|vite|next|docker)(\s|$)/u.test(title)
        ? "process"
        : "shell");
  return { turn, childKind, program: reported?.program, parentId: reported?.parentId };
};

export const liveFacts = (state: ComputersState, computerId?: string) => {
  const facts = new Map<SessionId, TerminalFacts>();
  for (const [id, { world }] of Object.entries(state.live)) {
    if (world.state !== "ready" || (computerId && id !== computerId)) continue;
    const names = new Map(
      world.spaces.flatMap((space) =>
        space.tabs.flatMap((tab) => (tab.name ? tab.terminals.map((address) => [address, tab.name] as const) : [])),
      ),
    );
    for (const terminal of world.terminals) {
      if (!terminal.sessionId) continue;
      const { turn, program } = liveDetail(world, terminal);
      facts.set(terminal.sessionId, {
        sessionId: terminal.sessionId,
        name: names.get(terminal.address) ?? terminal.name,
        title: terminalLabel(terminal),
        agent: terminal.agent,
        cwd: terminal.cwd,
        turn,
        process: program ? { name: program, argv: [] } : null,
      });
    }
  }
  return facts;
};

export type Lineage = {
  readonly parentId?: SessionId | null;
  readonly childKind?: ChildKind;
  readonly turn?: number;
  readonly depth?: number;
};

type Item = Lineage & { readonly computerId?: string; readonly sessionIds: readonly SessionId[] };

export const orderedTree = <T extends Item>(items: readonly T[], state: ComputersState): (T & Lineage)[] => {
  const bySession = new Map(items.flatMap((item) => item.sessionIds.map((id) => [id, item] as const)));
  const lineage = new Map<SessionId, Lineage>();
  const order = new Set<T>();
  for (const { world } of Object.values(state.live)) {
    const ids = new Map(world.terminals.map((t) => [t.address, t.sessionId]));
    for (const terminal of world.terminals) {
      if (!terminal.sessionId) continue;
      const { childKind, turn, parentId } = liveDetail(world, terminal);
      lineage.set(terminal.sessionId, {
        childKind,
        turn,
        parentId: parentId ?? (terminal.parent ? ids.get(terminal.parent) : null) ?? null,
      });
    }
    for (const space of world.spaces)
      for (const tab of space.tabs)
        for (const address of tab.terminals) {
          const sessionId = ids.get(address);
          const item = sessionId && bySession.get(sessionId);
          if (item) order.add(item);
        }
  }
  const children = new Map<T, T[]>();
  const roots: T[] = [];
  const info = (item: T) => item.sessionIds.flatMap((id) => lineage.get(id) ?? [])[0];
  for (const item of items) order.add(item);
  for (const item of order) {
    const id = info(item)?.parentId ?? item.parentId;
    const parent = id && bySession.get(id);
    if (!parent || item === parent || parent.computerId !== item.computerId) roots.push(item);
    else {
      const group = children.get(parent) ?? [];
      group.push(item);
      children.set(parent, group);
    }
  }
  const result: (T & Lineage)[] = [];
  const visit = (item: T, depth: number) => {
    if (!order.delete(item)) return;
    result.push({ ...item, ...info(item), depth });
    if (depth < 32) for (const child of children.get(item) ?? []) visit(child, depth + 1);
  };
  for (const root of roots) visit(root, 0);
  for (const item of order) visit(item, 0);
  return result;
};
