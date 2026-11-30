/**
 * The runner's view of terminal agents (spec 2692): start a stage tab from a
 * template, read its agent status and screen, type into it, interrupt it, end
 * it, and find a stage's live tab by its `factory_stage_run` label after a
 * restart. `createFactoryTerminalPort` adapts the gateway's terminal-agent
 * services; tests use a fake with the same shape.
 */
import type { TerminalRef, TerminalTab, TerminalWorkspace } from "@matrix-os/contracts";
import type { TerminalAgents, TerminalCaller } from "../../terminal-agent/agents.js";
import type { TerminalAgentRegistry } from "../../terminal-agent/registry.js";
import type { TerminalAgentStatusSource } from "../../terminal-agent/status-source.js";
import { terminalRefKey } from "../../terminal-agent/status-source.js";
import { TerminalAgentVerbError, type TerminalAgentStatus, type TerminalAgentVerbs } from "../../terminal-agent/verbs.js";

/** The label every factory stage tab carries; its value is the stage run id. */
export const FACTORY_STAGE_RUN_LABEL = "factory_stage_run";

/** What the runner sees of a stage tab: the agent's own status, or `exited` once the tab ended. */
export type FactoryTabStatus = TerminalAgentStatus | "exited" | "unknown";

export interface FactoryTerminalStartInput {
  name: string;
  cwd: string;
  template: string;
  /** The short pointer first message (< 1 KiB). Never card or ticket text. */
  task: string;
  labels: Record<string, string>;
}

export interface FactoryTerminalPort {
  start(input: FactoryTerminalStartInput): Promise<{ ref: TerminalRef; firstMessageSent: boolean }>;
  status(ref: TerminalRef): Promise<FactoryTabStatus>;
  /** The visible screen, for output-change (stall) detection. */
  screen(ref: TerminalRef): Promise<string>;
  /** Type text into the session. Throws `TerminalAgentVerbError` when it was definitely not typed. */
  send(ref: TerminalRef, text: string): Promise<void>;
  interrupt(ref: TerminalRef): Promise<void>;
  terminate(ref: TerminalRef): Promise<void>;
  /** The live tab labelled with this stage run, if any. */
  findStageTab(stageRunId: string): Promise<TerminalRef | undefined>;
  /**
   * The `factory_stage_run` label of the caller's own tab (resolved from its
   * zellij session and pane the way other local terminal routes resolve their
   * caller); null when the caller is not in a live labelled stage tab.
   */
  callerStageRun(caller: TerminalCaller): Promise<string | null>;
}

export interface FactoryTerminalRuntime {
  listWorkspaces(): Promise<TerminalWorkspace[]>;
  terminateTab(ref: TerminalRef, expectedIncarnation?: string): Promise<void>;
}

function isLive(tab: TerminalTab | undefined): boolean {
  return Boolean(tab) && tab!.status !== "exited" && tab!.status !== "failed";
}

async function findTab(runtime: FactoryTerminalRuntime, ref: TerminalRef): Promise<TerminalTab | undefined> {
  const workspace = (await runtime.listWorkspaces()).find((candidate) => candidate.id === ref.workspaceId);
  return workspace?.tabs.find((candidate) => candidate.id === ref.tabId);
}

/** A registry record's tab is live and still the labelled incarnation (a tab id can be reused by a later one). */
async function liveIncarnationOf(runtime: FactoryTerminalRuntime, record: { ref: TerminalRef; incarnation?: string | null }): Promise<boolean> {
  const tab = await findTab(runtime, record.ref);
  if (!isLive(tab)) return false;
  return !(record.incarnation && tab!.incarnation && record.incarnation !== tab!.incarnation);
}

/** Adapt the gateway's terminal-agent services to the runner's port. */
export function createFactoryTerminalPort(options: {
  agents: Pick<TerminalAgents, "run" | "resolveCaller">;
  verbs: Pick<TerminalAgentVerbs, "send" | "interrupt" | "read">;
  status: TerminalAgentStatusSource;
  registry: Pick<TerminalAgentRegistry, "list">;
  runtime: FactoryTerminalRuntime;
  /** The project workspace stage tabs open in; defaults to the reserved `main` workspace. */
  projectId?: string;
}): FactoryTerminalPort {
  const liveIncarnation = (record: { ref: TerminalRef; incarnation?: string | null }) => liveIncarnationOf(options.runtime, record);
  return {
    async start(input) {
      const result = await options.agents.run({
        ...(options.projectId ? { projectId: options.projectId } : {}),
        name: input.name,
        cwd: input.cwd,
        template: input.template,
        task: input.task,
        labels: input.labels,
        noParent: true,
      });
      return { ref: result.ref, firstMessageSent: result.firstMessage?.sent === true };
    },
    async status(ref) {
      const tab = await findTab(options.runtime, ref);
      if (!isLive(tab)) return "exited";
      return (await options.status.get(ref))?.status ?? "unknown";
    },
    async screen(ref) {
      return (await options.verbs.read(ref, { lines: 40 })).screen;
    },
    async send(ref, text) {
      await options.verbs.send(ref, { text, deferWhileTyping: true });
    },
    async interrupt(ref) {
      try {
        await options.verbs.interrupt(ref);
      } catch (error: unknown) {
        // An agent that already ended has nothing to interrupt.
        if (error instanceof TerminalAgentVerbError && (error.code === "finished" || error.code === "not_found")) return;
        throw error;
      }
    },
    async terminate(ref) {
      const tab = await findTab(options.runtime, ref);
      if (!isLive(tab)) return;
      await options.runtime.terminateTab(ref, tab!.incarnation);
    },
    async findStageTab(stageRunId) {
      const records = await options.registry.list();
      const record = records.find((candidate) => candidate.labels[FACTORY_STAGE_RUN_LABEL] === stageRunId);
      if (!record) return undefined;
      return await liveIncarnation(record) ? record.ref : undefined;
    },
    async callerStageRun(caller) {
      const ref = await options.agents.resolveCaller(caller);
      if (!ref) return null;
      const records = await options.registry.list();
      const record = records.find((candidate) => terminalRefKey(candidate.ref) === terminalRefKey(ref));
      const stageRunId = record?.labels[FACTORY_STAGE_RUN_LABEL];
      if (!record || !stageRunId) return null;
      return await liveIncarnation(record) ? stageRunId : null;
    },
  };
}

export { terminalRefKey };
