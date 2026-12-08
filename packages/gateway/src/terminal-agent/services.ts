import { join } from "node:path";
import type { TerminalRuntimeSocketClient } from "@matrix-os/terminal-runtime";
import type { AgentOrchestrationKernelTools, TerminalAgentKernelTools } from "@matrix-os/kernel";
import type { TerminalWorkspaceProjectAdmission } from "../shell/workspace-routes.js";
import { TerminalAgentVerbError } from "./verbs.js";
import type { TerminalRef } from "@matrix-os/contracts";
import { createTerminalAgents, type TerminalAgents, type TerminalRunInput, type TerminalRunResult } from "./agents.js";
import { createTerminalEventHub, type TerminalEventHub } from "./events.js";
import { createTerminalSeenStore } from "./seen-store.js";
import { createTerminalInputActivity, type TerminalInputActivity } from "./input-activity.js";
import { createTerminalAgentRegistry, MAX_TERMINAL_LABELS } from "./registry.js";
import { createTerminalAgentStatusSource, type TerminalAgentStatusSource } from "./status-source.js";
import { startTerminalAgentSupervisor } from "./supervisor.js";
import { createTerminalTemplates, type TerminalTemplates } from "./templates.js";
import { createTerminalAgentVerbs, type TerminalAgentVerbs } from "./verbs.js";
import { createTerminalWaiter, type TerminalWaiter } from "./wait.js";
import { withHerdrTerminals, type HerdrTerminalSource } from "../herdr/verb-runtime.js";

export interface TerminalAgentServices {
  inputActivity: TerminalInputActivity;
  status: TerminalAgentStatusSource;
  verbs: TerminalAgentVerbs;
  waiter: TerminalWaiter;
  events: TerminalEventHub;
  templates: TerminalTemplates;
  agents: TerminalAgents;
  kernelTools: TerminalAgentKernelTools;
  /**
   * Agent orchestration (spec 2782) launches and writes only through these: each one passes
   * the same project admission as the terminal routes and the kernel's tools.
   */
  admitted: AdmittedTerminalCalls;
  /**
   * WS-4 (spec 2782 CLI-2) plugs its agents_* tools in once its services start; the kernel's
   * tools are bound at registration to a delegate that answers `unavailable` until then.
   */
  setOrchestration(tools: AgentOrchestrationKernelTools | null): void;
  close(): Promise<void>;
}

/** The label a WS-4 launch carries, so an interrupted spawn's terminal can be found by its request id. */
export const SPAWN_REQUEST_LABEL = "matrix.spawn-request";

export interface AdmittedTerminalCalls {
  /** `requestId` (the spawn's clientRequestId) is kept on the tab so `findLaunch` can find it later. */
  run(input: TerminalRunInput & { requestId?: string }): Promise<TerminalRunResult>;
  send(ref: TerminalRef, text: string): Promise<void>;
  interrupt(ref: TerminalRef): Promise<void>;
  stop(ref: TerminalRef): Promise<void>;
  /** Ends exactly the tab a launch made when that launch could not be recorded. Cleanup, so no admission. */
  discard(ref: TerminalRef, incarnation?: string): Promise<void>;
  /** The running tab an earlier launch for this request id made, if any. */
  findLaunch(requestId: string): Promise<{ ref: TerminalRef; incarnation?: string } | null>;
}

/**
 * Everything behind Herdr-style terminal agents, built once at gateway startup
 * over the terminal runtime client and shared by HTTP routes, the events socket
 * and the kernel's IPC tools.
 */
export function createTerminalAgentServices(options: {
  runtime: TerminalRuntimeSocketClient;
  homePath: string;
  /** The terminal owner; the kernel acts as this owner and only when there is exactly one. */
  terminalOwnerIds: readonly string[];
  projectAdmission: TerminalWorkspaceProjectAdmission;
  /** The owner's Herdr terminals (spec 2701): reachable by verbs, waits, events and attention, never by agents. */
  herdr?: HerdrTerminalSource;
}): TerminalAgentServices {
  const { runtime, homePath } = options;
  // Verbs, waits and events see Herdr terminals; starting and supervising agents stays on Matrix tabs.
  const pipelineRuntime = options.herdr ? withHerdrTerminals(runtime, options.herdr) : runtime;
  const owners = [...new Set(options.terminalOwnerIds.map((id) => id.trim()).filter(Boolean))];
  const ownerId = () => {
    if (owners.length !== 1) throw new TerminalAgentVerbError("not_found");
    return owners[0]!;
  };
  const admitWorkspace = async <T>(workspaceId: string, operation: () => Promise<T>): Promise<T> =>
    options.projectAdmission.withWorkspace(ownerId(), workspaceId, "run", operation);
  const inputActivity = createTerminalInputActivity();
  const status = createTerminalAgentStatusSource({ runtime: pipelineRuntime });
  const verbs = createTerminalAgentVerbs({
    runtime: pipelineRuntime,
    inputActivity,
    agentStatus: async (ref) => (await status.get(ref))?.status,
    onSent: (ref) => status.noteSent?.(ref),
  });
  const waiter = createTerminalWaiter({ runtime: pipelineRuntime, status });
  // When each tab was last opened, shared by every window and device (spec 2706).
  const seen = createTerminalSeenStore({ path: join(homePath, "system", "terminal-seen.json") });
  const seenLoaded = seen.load().catch((error: unknown) => {
    console.warn("[gateway] terminal seen load failed", error instanceof Error ? error.name : "unknown_error");
  });
  const events = createTerminalEventHub({ runtime: pipelineRuntime, status, seen });
  const templates = createTerminalTemplates({ homePath });
  const agents = createTerminalAgents({
    runtime,
    verbs,
    status,
    registry: createTerminalAgentRegistry({ homePath }),
    templates,
    admitWorkspace,
  });
  const supervisor = startTerminalAgentSupervisor({ agents });
  let orchestration: AgentOrchestrationKernelTools | null = null;
  const orchestrationOrFail = (): AgentOrchestrationKernelTools => {
    if (!orchestration) throw Object.assign(new Error("agent orchestration unavailable"), { code: "unavailable" });
    return orchestration;
  };
  const kernelTools: TerminalAgentKernelTools = {
    async list() {
      const [workspaces, statuses] = await Promise.all([pipelineRuntime.listWorkspaces(), status.list()]);
      return workspaces.map((workspace) => ({
        workspaceId: workspace.id,
        ...(workspace.scope === "project" ? { projectId: workspace.projectId } : {}),
        tabs: workspace.tabs.filter((tab) => tab.accessScope === "owner").map((tab) => ({
          tabId: tab.id,
          name: tab.name,
          cwd: tab.cwd,
          state: tab.status === "exited" || tab.status === "failed" ? "finished" : "live",
          ...(tab.exitCode !== undefined && tab.exitCode !== null ? { exitCode: tab.exitCode } : {}),
          ...(statuses.get(`${workspace.id}:${tab.id}`) ? { agentStatus: statuses.get(`${workspace.id}:${tab.id}`)!.status } : {}),
        })),
      }));
    },
    templates: async () => (await templates.list()).map(({ name, description }) => ({ name, description })),
    // The kernel passes the same project admission as the HTTP routes.
    run: async (input) => options.projectAdmission.withProject(ownerId(), input.projectId, "run", () => agents.run({ ...input, noParent: true })),
    read: (ref, lines) => verbs.read(ref, { lines }),
    send: (ref, text) => admitWorkspace(ref.workspaceId, () => verbs.send(ref, { text })),
    keys: (ref, keys) => admitWorkspace(ref.workspaceId, () => verbs.keys(ref, { keys })),
    interrupt: (ref) => admitWorkspace(ref.workspaceId, () => verbs.interrupt(ref)),
    wait: (ref, input) => waiter.wait(ref, input),
    orchestration: {
      // Same project admission as `run` above: a shared or fenced project refuses the launch.
      spawn: async (input) => {
        const tools = orchestrationOrFail();
        return options.projectAdmission.withProject(ownerId(), input.projectId, "run", () => tools.spawn(input));
      },
      children: async (input) => orchestrationOrFail().children(input),
      wait: async (input) => orchestrationOrFail().wait(input),
      notes: async (input) => orchestrationOrFail().notes(input),
      ask: async (input) => orchestrationOrFail().ask(input),
    },
  };
  const admitted: AdmittedTerminalCalls = {
    run: async ({ requestId, ...input }) => {
      // A launch that already uses every label slot goes untagged rather than refused.
      const tagged = requestId && Object.keys(input.labels ?? {}).length < MAX_TERMINAL_LABELS;
      const labels = tagged ? { ...input.labels, [SPAWN_REQUEST_LABEL]: requestId } : input.labels;
      return options.projectAdmission.withProject(ownerId(), input.projectId, "run", () => agents.run({ ...input, ...(labels ? { labels } : {}) }));
    },
    send: async (ref, text) => { await admitWorkspace(ref.workspaceId, () => verbs.send(ref, { text })); },
    interrupt: async (ref) => { await admitWorkspace(ref.workspaceId, () => verbs.interrupt(ref)); },
    // `agents.stop` admits the workspace itself.
    stop: (ref) => agents.stop(ref),
    discard: (ref, incarnation) => runtime.terminateTab(ref, incarnation),
    findLaunch: async (requestId) => (await agents.findByLabel(SPAWN_REQUEST_LABEL, requestId))[0] ?? null,
  };
  return {
    inputActivity, status, verbs, waiter, events, templates, agents, kernelTools, admitted,
    setOrchestration(tools) {
      orchestration = tools;
    },
    async close() {
      // Subscribers and waiters first, so nothing touches the runtime client after it closes.
      events.shutdown();
      waiter.shutdown();
      // Ends child waits and cancels pending notes, so the supervisor's pass ends quickly.
      await agents.close();
      await supervisor.close();
      await seenLoaded;
      await seen.close();
    },
  };
}
