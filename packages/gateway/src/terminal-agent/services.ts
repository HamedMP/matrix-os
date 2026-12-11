import type { FindIndexedFolderProject, ResolveFolderProject } from "../project-folder-metadata.js";
import { AsyncLocalStorage } from "node:async_hooks";
import { createHash } from "node:crypto";
import { join } from "node:path";
import { createTaskWorktreeResolver } from "./task-worktree.js";
import { createLaunchProjects, type LaunchProjectLookup, type LaunchProjects } from "./launch-project.js";
import { hostedLaunchRepoScope, readHostedLaunchRepoFacts, type TerminalRuntimeSocketClient } from "@matrix-os/terminal-runtime";
import type { AgentOrchestrationKernelTools, TerminalAgentKernelTools } from "@matrix-os/kernel";
import type { TerminalWorkspaceProjectAdmission } from "../shell/workspace-routes.js";
import { TerminalAgentVerbError } from "./verbs.js";
import type { TerminalRef, TerminalTab } from "@matrix-os/contracts";
import { createTerminalAgents, type TerminalAgents, type TerminalRunInput, type TerminalRunResult } from "./agents.js";
import { createTerminalEventHub, type TerminalEventHub } from "./events.js";
import type { NativeSidebarTopicReader, NativeSidebarTopicRef } from "./sidebar-facts.js";
import { createTerminalSeenStore } from "./seen-store.js";
import { createTerminalInputActivity, type TerminalInputActivity } from "./input-activity.js";
import { createTerminalAgentRegistry, MAX_TERMINAL_LABELS } from "./registry.js";
import { createTerminalAgentStatusSource, terminalRefKey, type TerminalAgentStatusSource } from "./status-source.js";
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
  launchProjects: LaunchProjects;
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
  setOrchestration(tools: AgentOrchestrationKernelTools | null, promptLookup?: (tab: TerminalTab) => Promise<boolean>): void;
  hasOpenApproval(tab: TerminalTab): Promise<boolean>;
  close(): Promise<void>;
}

/** The label a WS-4 launch carries when a slot is free; `matrix shell` users see which spawn made a tab. */
export const SPAWN_REQUEST_LABEL = "matrix.spawn-request";
/** How many launches one request can have had: each launch after an ended one takes the next id. */
const MAX_LAUNCHES_PER_REQUEST = 8;
/**
 * The tab ids a spawn request's launches are created under, in order. The id is the launch's
 * identity: the runtime has it from the moment the tab exists, whatever labels the tab carries
 * and whether or not the gateway lived to write its record.
 */
const launchTabIds = (requestId: string): string[] => Array.from({ length: MAX_LAUNCHES_PER_REQUEST }, (_, launch) =>
  `tt_${createHash("sha256").update(`matrix-spawn-launch-v1\0${requestId}\0${launch}`).digest("hex").slice(0, 32)}`);

export interface AdmittedTerminalCalls {
  /**
   * `requestId` (the spawn's clientRequestId) decides the tab's id, so `findLaunch` can find it later.
   * The project is the one named or, when none is, the one that owns `cwd`: a launch that gives
   * only a folder passes the same fence and lands in that project's workspace.
   */
  run(input: TerminalRunInput & { requestId?: string; worktreePrepared?: true }): Promise<TerminalRunResult>;
  /** The fence of a project (slug or id) for work that starts no terminal, such as a worktree operation. */
  forProject<T>(project: string, kind: "write" | "run", operation: () => Promise<T>): Promise<T>;
  /** The fence of whichever project owns `path`, such as for a test command run in it; none when no project does. */
  forPath<T>(path: string, kind: "write" | "run", operation: () => Promise<T>): Promise<T>;
  send(ref: TerminalRef, text: string): Promise<void>;
  interrupt(ref: TerminalRef): Promise<void>;
  stop(ref: TerminalRef, expectedIncarnation?: string): Promise<void>;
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
  nativeTopic?: NativeSidebarTopicReader;
  nativeTopicCandidates?: () => readonly NativeSidebarTopicRef[];
  projectAdmission: TerminalWorkspaceProjectAdmission;
  /** The owner's Herdr terminals (spec 2701): reachable by verbs, waits, events and attention, never by agents. */
  herdr?: HerdrTerminalSource;
  /** How a launch's folder is matched to its project; the project registry by default. */
  projects?: LaunchProjectLookup;
  runtimeSlot?: string;
  folderProjects?: {
    ensureFolderProject: ResolveFolderProject;
    findIndexedFolderProject: FindIndexedFolderProject;
  };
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
  const taskWorktree = createTaskWorktreeResolver(homePath);
  const folders = options.folderProjects;
  const launchProjects = createLaunchProjects({
    homePath, lookup: options.projects, runtimeSlot: options.runtimeSlot,
    ensureFolder: folders && (path => folders.ensureFolderProject({ path, ownerScope: { type: "user", id: ownerId() } })),
    findIndexedProject: folders && (path => folders.findIndexedFolderProject({ path, ownerScope: { type: "user", id: ownerId() } })),
  });
  // Projects this call chain is already admitted to. The fence is one queue per project and not
  // re-entrant: a launch made from inside a project's admission (the kernel's spawn) is part of it.
  // `live` ends with the admission, so work it leaves running in the background is admitted again.
  const admittedProjects = new AsyncLocalStorage<ReadonlyArray<{ projectId: string; live: boolean }>>();
  const admitProject = async <T>(projectId: string | undefined, kind: "write" | "run", operation: () => Promise<T>): Promise<T> => {
    const held = admittedProjects.getStore() ?? [];
    if (projectId && held.some((frame) => frame.live && frame.projectId === projectId)) return operation();
    return options.projectAdmission.withProject(ownerId(), projectId, kind, async () => {
      if (!projectId) return operation();
      const frame = { projectId, live: true };
      try {
        return await admittedProjects.run([...held, frame], operation);
      } finally {
        frame.live = false;
      }
    });
  };
  const inputActivity = createTerminalInputActivity();
  const status = createTerminalAgentStatusSource({ runtime: pipelineRuntime });
  const verbs = createTerminalAgentVerbs({
    runtime: pipelineRuntime,
    inputActivity,
    agentStatus: async (ref) => (await status.get(ref))?.status,
    onSent: (ref, turn) => status.noteSent?.(ref, turn),
    // The turn read costs a status scan per send, so it runs only with untimed statuses on (D58).
    ...(process.env.MATRIX_TERMINAL_UNTIMED_STATUS === "1" && status.observeSendTurn
      ? { observeSendTurn: (ref: TerminalRef) => status.observeSendTurn!(ref) }
      : {}),
  });
  const waiter = createTerminalWaiter({ runtime: pipelineRuntime, status });
  // When each tab was last opened, shared by every window and device (spec 2706).
  const seen = createTerminalSeenStore({ path: join(homePath, "system", "terminal-seen.json") });
  const seenLoaded = seen.load().catch((error: unknown) => {
    console.warn("[gateway] terminal seen load failed", error instanceof Error ? error.name : "unknown_error");
  });
  const registry = createTerminalAgentRegistry({ homePath });
  // Registry children (agents/run) are children on screen too (spec 2772 agent-status S3).
  // The registry is a file; the event hub polls every second, so its parents are cached briefly.
  let parentsCache: { at: number; value: ReadonlyMap<string, string> } | null = null;
  const parents = async (): Promise<ReadonlyMap<string, string>> => {
    if (parentsCache && Date.now() - parentsCache.at < 2_000) return parentsCache.value;
    const value = new Map((await registry.list()).flatMap((record) => (
      record.parent ? [[terminalRefKey(record.ref), terminalRefKey(record.parent)] as const] : [])));
    parentsCache = { at: Date.now(), value };
    return value;
  };
  const launchRepoScope = hostedLaunchRepoScope(homePath);
  const ownLaunchRepos = launchRepoScope && options.terminalOwnerIds.includes(launchRepoScope.ownerId)
    && (options.runtimeSlot ?? "primary") === launchRepoScope.runtimeSlot;
  const events = createTerminalEventHub({ runtime: pipelineRuntime, status, seen, parents,
    launchRepos: ownLaunchRepos ? () => readHostedLaunchRepoFacts(launchRepoScope) : undefined,
    nativeTopic: options.nativeTopic, nativeTopicCandidates: options.nativeTopicCandidates });
  const templates = createTerminalTemplates({ homePath });
  const agents = createTerminalAgents({
    runtime,
    verbs,
    status,
    registry,
    templates,
    admitWorkspace,
  });
  const supervisor = startTerminalAgentSupervisor({ agents });
  let orchestration: AgentOrchestrationKernelTools | null = null;
  let hasOpenApproval: ((tab: TerminalTab) => Promise<boolean>) | undefined;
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
    // Resolve the folder and check admission for both launch and the first task, as for Studio spawns.
    run: (input) => admitted.run({ ...input, noParent: true }),
    read: (ref, lines) => verbs.read(ref, { lines }),
    send: (ref, text) => admitWorkspace(ref.workspaceId, () => verbs.send(ref, { text })),
    keys: (ref, keys) => admitWorkspace(ref.workspaceId, () => verbs.keys(ref, { keys })),
    interrupt: (ref) => admitWorkspace(ref.workspaceId, () => verbs.interrupt(ref)),
    wait: (ref, input) => waiter.wait(ref, input),
    orchestration: {
      // Same project admission as `run` above: a shared or fenced project refuses the launch.
      spawn: async (input) => {
        const tools = orchestrationOrFail();
        return admitProject(input.projectId, "run", () => tools.spawn(input));
      },
      children: async (input) => orchestrationOrFail().children(input),
      wait: async (input) => orchestrationOrFail().wait(input),
      notes: async (input) => orchestrationOrFail().notes(input),
      ask: async (input) => orchestrationOrFail().ask(input),
    },
  };
  /** Every tab, running or ended, that a launch for this request was created under. */
  const launchTabs = async (requestId: string) => {
    const ids = launchTabIds(requestId);
    const tabs = (await runtime.listWorkspaces()).flatMap((workspace) => workspace.tabs
      .filter((tab) => ids.includes(tab.id)).map((tab) => ({ ref: { workspaceId: workspace.id, tabId: tab.id }, tab })));
    return { ids, tabs };
  };
  const admitted: AdmittedTerminalCalls = {
    run: async ({ requestId, worktreePrepared, ...input }) => {
      // The label is a convenience only: a launch that uses every label slot simply has none.
      const tagged = requestId && Object.keys(input.labels ?? {}).length < MAX_TERMINAL_LABELS;
      const labels = tagged ? { ...input.labels, [SPAWN_REQUEST_LABEL]: requestId } : input.labels;
      // The authoritative project: a folder inside a project is fenced with it even when the caller names none.
      const projectId = await launchProjects.forLaunch(input.projectId, input.cwd);
      // Release admission once the tab exists so other racers can boot in parallel.
      // The eventual send takes its own admission against the same project.
      let launched!: Promise<TerminalRunResult>;
      await admitProject(projectId, "run", async () => {
        let tabId: string | undefined;
        if (requestId) {
          // The tab id comes from the request, so a retry finds (and never duplicates) its launch.
          // An ended tab keeps its id in the runtime, so a launch after it takes the next one.
          const { ids, tabs } = await launchTabs(requestId);
          tabId = ids.find((id) => !tabs.some((used) => used.tab.id === id));
          if (!tabId) throw new TerminalAgentVerbError("finished");
        }
        const cwd = projectId && requestId && !worktreePrepared
          ? await taskWorktree(ownerId(), projectId, requestId, input.cwd)
          : input.cwd;
        await new Promise<void>((started, failed) => {
          launched = agents.run({
            ...input, cwd, ...(projectId ? { projectId } : {}), ...(labels ? { labels } : {}), ...(tabId ? { tabId } : {}),
            onStarted: (start) => {
              try {
                input.onStarted?.(start);
              } finally {
                started();
              }
            },
          }, (send) => options.projectAdmission.withProject(ownerId(), projectId, "run", send));
          launched.then(() => started(), failed);
        });
      });
      return launched;
    },
    forProject: async (project, kind, operation) => admitProject(await launchProjects.byRef(project), kind, operation),
    forPath: async (path, kind, operation) => admitProject(await launchProjects.ofPath(path), kind, operation),
    send: async (ref, text) => { await admitWorkspace(ref.workspaceId, () => verbs.send(ref, { text })); },
    interrupt: async (ref) => { await admitWorkspace(ref.workspaceId, () => verbs.interrupt(ref)); },
    // `agents.stop` admits the workspace itself.
    stop: (ref, expectedIncarnation) => agents.stop(ref, expectedIncarnation),
    discard: (ref, incarnation) => runtime.terminateTab(ref, incarnation),
    findLaunch: async (requestId) => {
      const running = (await launchTabs(requestId)).tabs
        .find(({ tab }) => tab.accessScope === "owner" && tab.status !== "exited" && tab.status !== "failed");
      if (running) return { ref: running.ref, ...(running.tab.incarnation ? { incarnation: running.tab.incarnation } : {}) };
      // A tab the runtime created under its own id (one that did not take the requested id) is found by its label.
      return (await agents.findByLabel(SPAWN_REQUEST_LABEL, requestId))[0] ?? null;
    },
  };
  return {
    inputActivity, status, verbs, waiter, events, templates, agents, launchProjects, kernelTools, admitted,
    setOrchestration(tools, promptLookup) {
      orchestration = tools;
      hasOpenApproval = promptLookup;
    },
    hasOpenApproval: (tab) => hasOpenApproval?.(tab) ?? Promise.resolve(false),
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
