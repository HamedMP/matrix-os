import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { HostedHerdrWorkspaceSchema, type HostedHerdrWorkspace } from "@matrix-os/contracts";
import { isHostedAdoptedHerdrWorkspaceId } from "@matrix-os/contracts/herdr-terminals";
import { StudioComputerIdSchema } from "@matrix-os/contracts/studio";
import type { TreeProject, TreeSession } from "@matrix-os/ui/studio";
import type { TerminalTabFacts } from "@matrix-os/ui/terminal-agents";
import { useConnection } from "../../stores/connection";
import { useTerminalAgentEvents, wireTerminalAgentEvents } from "../../stores/terminal-agent-events";
import { openExactStudioTerminal } from "./desktop-exact-terminal";
import { captureStudioRuntime } from "./studio-terminal-launch";

interface HostedPane {
  workspace: HostedHerdrWorkspace;
  tab: HostedHerdrWorkspace["tabs"][number];
}

interface Catalog {
  owner: string;
  members: ReadonlyMap<string, HostedPane>;
}

const REFRESH_MS = 30_000;
const MAX_ADOPTED_PANES = 10_000;

function parseCatalog(value: { workspaces: unknown }, owner: string): Catalog {
  const members = new Map<string, HostedPane>();
  if (!Array.isArray(value.workspaces)) return { owner, members };
  for (const raw of value.workspaces) {
    const parsed = HostedHerdrWorkspaceSchema.safeParse(raw);
    if (!parsed.success || !isHostedAdoptedHerdrWorkspaceId(parsed.data.id)) continue;
    const workspace = parsed.data;
    for (const tab of workspace.tabs) {
      if (members.size >= MAX_ADOPTED_PANES) return { owner, members };
      members.set(`${workspace.id}:${tab.id}`, { workspace, tab });
    }
  }
  return { owner, members };
}

function joinCurrentPane({ workspace, tab }: HostedPane, observed: TerminalTabFacts | undefined) {
  const sidebar = observed?.sidebar;
  return observed?.state === "live" && observed.ref.workspaceId === workspace.id && observed.ref.tabId === tab.id
    && sidebar?.incarnation === tab.incarnation
    && sidebar.workspaceTab.workspaceId === workspace.herdrSpace.id && sidebar.workspaceTab.tabId === tab.herdrTab.id
    ? sidebar : null;
}

function statusOf(status: TerminalTabFacts["agentStatus"]): TreeSession["status"] {
  switch (status) {
    case "working": return "working";
    case "blocked": return "needs-you";
    case "error": return "failed";
    case "done": return "done";
    default: return "idle";
  }
}

/** A discovered label cannot open a terminal. The owner inventory and live scoped proof have to agree. */
export function useDesktopHostedHerdr(owner: string | null, computerId: string) {
  const [inventory, setInventory] = useState<Catalog | null>(null);
  const last = useRef<Catalog | null>(null);
  const api = useConnection((s) => s.api);
  const tabs = useTerminalAgentEvents((state) => state.tabs);
  const eventOwner = useTerminalAgentEvents((state) => state.herdrOwner);
  const connected = useTerminalAgentEvents((state) => state.connected);

  useEffect(() => {
    if (!owner || !api) return;
    const binding = captureStudioRuntime(computerId);
    if (!binding?.current()) return;
    const lifetime = new AbortController();
    const { client } = binding;
    const ownerKey = owner;
    const current = () => !lifetime.signal.aborted && binding.current();
    const { platformHost, runtimeSlot } = useConnection.getState();
    const connect = (includeAdoptedHerdr: boolean) => wireTerminalAgentEvents({ baseUrl: platformHost, runtimeSlot,
      scope: { owner: ownerKey, current, includeAdoptedHerdr, onUnavailable: retireAdoptedProof } });
    let scoped = false;
    let streamEpoch = 0;
    let stopStream = connect(false);
    function selectStream(nextScoped: boolean) {
      if (nextScoped === scoped) return;
      scoped = nextScoped;
      stopStream = connect(scoped);
    }
    function retireAdoptedProof() {
      streamEpoch++;
      last.current = null;
      setInventory(null);
      selectStream(false);
    }
    let pending = false;
    async function refresh() {
      if (pending || !current()) return;
      pending = true;
      const attemptEpoch = streamEpoch;
      try {
        const response = await client.get<{ workspaces: unknown }>("/api/terminal/workspaces?scopes=herdr",
          { signal: lifetime.signal, maxBytes: 16 * 1024 * 1024 });
        if (!current() || attemptEpoch !== streamEpoch) return;
        const catalog = parseCatalog(response, ownerKey);
        last.current = catalog;
        setInventory(catalog);
        selectStream(catalog.members.size > 0);
      } catch (error: unknown) {
        if (current() && attemptEpoch === streamEpoch) {
          retireAdoptedProof();
          console.warn("[studio-herdr] Owner inventory unavailable", error instanceof Error ? error.name : "UnknownError");
        }
      } finally { pending = false; }
    }
    void refresh();
    const timer = window.setInterval(() => { if (document.visibilityState === "visible") void refresh(); }, REFRESH_MS);
    window.addEventListener("focus", refresh);
    return () => {
      lifetime.abort();
      stopStream();
      last.current = null;
      window.clearInterval(timer);
      window.removeEventListener("focus", refresh);
    };
  }, [api, computerId, owner]);

  const verify = useCallback((name: string, incarnation: string) => {
    const catalog = last.current;
    const events = useTerminalAgentEvents.getState();
    if (!owner || catalog?.owner !== owner || events.herdrOwner !== owner || !events.connected) return false;
    const pane = catalog.members.get(name);
    return Boolean(pane?.tab.incarnation === incarnation && joinCurrentPane(pane, events.tabs[name]));
  }, [owner]);

  return useMemo(() => {
    const computer = StudioComputerIdSchema.safeParse(computerId);
    const rows = new Map<string, TreeSession & { incarnation: string }>();
    const group = new Map<string, { id: string; name: string; sessions: TreeSession[]; blockTitleReplay: boolean }>();
    if (owner && computer.success && inventory?.owner === owner && eventOwner === owner && connected) {
      for (const [name, pane] of inventory.members) {
        const event = tabs[name];
        const facts = joinCurrentPane(pane, event);
        if (!facts) continue;
        const row = {
          id: name, kind: "terminal" as const, title: facts.agentSessionTitle ?? pane.tab.herdrTab.name ?? "Herdr terminal",
          blockTitleReplay: true,
          foregroundAgent: facts.foreground?.agent, status: statusOf(event?.agentStatus), incarnation: facts.incarnation,
        };
        rows.set(name, row);
        const workspace = group.get(pane.workspace.id) ?? { id: pane.workspace.id,
          name: pane.workspace.herdrSpace.name ?? "Herdr", sessions: [], blockTitleReplay: true };
        workspace.sessions.push(row);
        group.set(workspace.id, workspace);
      }
    }
    return {
      rows,
      workspaces: [...group.values()] satisfies NonNullable<TreeProject["workspaces"]>,
      verify,
      open(name: string) {
        const row = rows.get(name);
        const ref = inventory?.members.get(name);
        if (!owner || !computer.success || !row || !ref) return;
        openExactStudioTerminal({
          title: "Herdr terminal", computerId: computer.data, ref: { workspaceId: ref.workspace.id, tabId: ref.tab.id },
          birth: { source: "hosted-herdr", authority: owner, incarnation: row.incarnation }, verify,
        });
      },
    };
  }, [computerId, connected, eventOwner, inventory, owner, tabs, verify]);
}
