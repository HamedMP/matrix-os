/**
 * `agents.list`, `agents.events`, `agents.start` and `agents.stop` (spec 2797
 * → Operations to add). Sessions come from the workspace session orchestrator
 * over `agent-session-manager.ts`, which launches through `agent-launcher.ts`;
 * events come from the terminal event hub. Rows carry names and status only:
 * no working folder, transcript path or agent message text.
 */
import type { AppOsInput } from "@matrix-os/contracts/app-os";
import type { TerminalEventFrame, TerminalEventHub, TerminalTabFacts } from "../../terminal-agent/events.js";
import type { WorkspaceSessionOrchestrator } from "../../workspace-session-orchestrator.js";
import { ownerScopeFromPrincipal } from "../../request-principal.js";
import { OpError, type CallHandler, type OpSink, type SubscribeHandler } from "./types.js";

export type AgentsPort = Pick<WorkspaceSessionOrchestrator, "listSessions" | "getSession" | "startSession" | "stopSession">;
export type AgentEventsPort = Pick<TerminalEventHub, "subscribe">;

/** Tabs one stream remembers to name a status change; the hub's own snapshot cap. */
const MAX_TABS = 1_024;

interface SessionLike {
  id: string; kind: string; agent?: string; projectSlug?: string; ownerId: string;
  runtime: { status: string }; startedAt: string; lastActivityAt: string;
}

function failureCode(status: number): "not_found" | "conflict" | "busy" | "invalid_request" | "unavailable" {
  if (status === 404) return "not_found";
  if (status === 409) return "conflict";
  if (status === 429) return "busy";
  if (status === 400) return "invalid_request";
  return "unavailable";
}

function agentRow(session: SessionLike) {
  return {
    id: session.id,
    agent: session.agent ?? "shell",
    status: session.runtime.status,
    project: session.projectSlug ?? "",
    startedAt: session.startedAt,
    lastActivityAt: session.lastActivityAt,
  };
}

function tabRow(tab: TerminalTabFacts) {
  return {
    id: `${tab.ref.workspaceId}:${tab.ref.tabId}`,
    name: tab.name,
    state: tab.state,
    status: tab.agentStatus ?? "unknown",
  };
}
type TabRow = ReturnType<typeof tabRow>;

/** Projects hub frames to agent events. Tabs that never reported an agent status are left out. */
function projectFrames(sink: OpSink) {
  const tabs = new Map<string, TabRow>();
  const remember = (row: TabRow) => {
    tabs.delete(row.id);
    tabs.set(row.id, row);
    if (tabs.size > MAX_TABS) tabs.delete(tabs.keys().next().value!);
  };
  const change = (id: string, patch: Partial<TabRow>) => {
    const known = tabs.get(id);
    if (!known) return;
    const next = { ...known, ...patch };
    remember(next);
    sink.event({ type: "changed", agent: next });
  };
  return (frame: TerminalEventFrame) => {
    if (frame.type === "snapshot") {
      tabs.clear();
      const rows = frame.tabs.filter((tab) => tab.agentStatus !== undefined).map(tabRow).slice(0, MAX_TABS);
      for (const row of rows) remember(row);
      sink.event({ type: "snapshot", agents: rows });
    } else if (frame.type === "shutdown") {
      sink.close("unavailable");
    } else if (frame.type === "event") {
      const { event } = frame;
      const id = `${event.ref.workspaceId}:${event.ref.tabId}`;
      if (event.kind === "created") {
        if (event.tab.agentStatus === undefined) return;
        const row = tabRow(event.tab);
        remember(row);
        sink.event({ type: "changed", agent: row });
      } else if (event.kind === "removed") {
        if (tabs.delete(id)) sink.event({ type: "removed", id });
      } else if (event.kind === "finished") {
        change(id, { state: "finished" });
      } else if (event.kind === "status") {
        if (event.status === null) return;
        if (!tabs.has(id)) remember({ id, name: "", state: "live", status: "unknown" });
        change(id, { status: event.status });
      } else {
        change(id, { name: event.name });
      }
    }
    // `heartbeat`, `attention` and `missed` frames carry nothing for views; a snapshot follows `missed`.
  };
}

export function agentsOperations(port: AgentsPort | undefined, events: AgentEventsPort | undefined): Record<string, CallHandler | SubscribeHandler> {
  const agents = (): AgentsPort => {
    if (!port) throw new OpError("unavailable");
    return port;
  };

  return {
    "agents.list": {
      kind: "call",
      run: async (input: AppOsInput<"agents.list">, ctx) => {
        const listed = await agents().listSessions({ limit: input.limit ?? 100, ...(input.status ? { status: input.status } : {}) });
        if (!listed.ok) throw new OpError(failureCode(listed.status));
        return (listed.sessions as unknown as SessionLike[])
          .filter((session) => session.kind === "agent" && session.ownerId === ctx.principal.userId)
          .map(agentRow);
      },
    },
    "agents.events": {
      kind: "subscribe",
      open: async (_input: AppOsInput<"agents.events">, _ctx, sink) => {
        if (!events) throw new OpError("unavailable");
        const send = projectFrames(sink);
        const subscription = events.subscribe({ send, close: () => sink.close("closed") });
        return { close: () => subscription.close() };
      },
    },
    "agents.start": {
      kind: "call",
      run: async (input: AppOsInput<"agents.start">, ctx) => {
        const started = await agents().startSession({
          principal: ctx.principal,
          ownerScope: ownerScopeFromPrincipal(ctx.principal),
          request: {
            kind: "agent",
            agent: input.agent,
            ...(input.prompt ? { prompt: input.prompt } : {}),
            ...(input.projectSlug ? { projectSlug: input.projectSlug } : {}),
          },
        });
        if (!started.ok) throw new OpError(failureCode(started.status));
        return { id: started.session.id };
      },
    },
    "agents.stop": {
      kind: "call",
      run: async (input: AppOsInput<"agents.stop">, ctx) => {
        const found = await agents().getSession(input.id);
        // Another owner's session answers like a missing one, so existence is not leaked.
        if (!found.ok || found.session.ownerId !== ctx.principal.userId) throw new OpError("not_found");
        const stopped = await agents().stopSession(input.id);
        if (!stopped.ok) throw new OpError(failureCode(stopped.status));
        return { ok: true };
      },
    },
  };
}
