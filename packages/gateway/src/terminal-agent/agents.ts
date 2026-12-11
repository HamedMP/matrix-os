import { createChildWaitPoller, type TerminalChildrenWaitResult } from "./child-observations.js";
export type { TerminalChildWaitObservation, TerminalChildrenWaitResult } from "./child-observations.js";
import { setTimeout as delay } from "node:timers/promises";
import { TerminalRefSchema, type TerminalRef, type TerminalTab, type TerminalWorkspace } from "@matrix-os/contracts";
import { z } from "zod/v4";
import type { TerminalAgentRegistry, TerminalAgentRecord, TerminalFirstMessage } from "./registry.js";
import { MAX_TERMINAL_LABELS, TerminalLabelKeySchema, TerminalLabelValueSchema } from "./registry.js";
import type { TerminalAgentStatusSource } from "./status-source.js";
import { terminalRefKey } from "./status-source.js";
import type { TerminalTemplates } from "./templates.js";
import { captureTerminalScreen, TERMINAL_SEND_TEXT_MAX_CHARS, TerminalAgentVerbError, type TerminalAgentStatus, type TerminalAgentVerbs } from "./verbs.js";
import { TerminalWaitCapacityError } from "./wait.js";
import { createTerminalLineageQueue } from "./lineage-queue.js";

const READY_TIMEOUT_MS = 60_000;
// Child waits each poll the registry and runtime; bound them like single-tab waits.
const MAX_CHILD_WAITS = 64;
const MAX_CHILD_WAITS_PER_PARENT = 4;
const READY_POLL_MS = 500;
const SCREEN_SETTLE_MS = 3_000;
const MAX_FIRST_MESSAGE_CHARS = TERMINAL_SEND_TEXT_MAX_CHARS;
// Room the `<matrix from=…>` envelope needs around a report.
const ENVELOPE_RESERVE_CHARS = 256;
/** The longest report a child may send, so the enveloped text still fits one send. */
export const TERMINAL_REPORT_MAX_CHARS = TERMINAL_SEND_TEXT_MAX_CHARS - ENVELOPE_RESERVE_CHARS;
// A record this young may belong to a tab created after the pass listed tabs.
const PRUNE_GRACE_MS = 60_000;
// A note to a parent waits this long for a person's draft, then retries next pass.
const NOTE_HOLD_MS = 2_000;
// Report counts per child, so a report wakes `wait-children any`; oldest out past the cap.
const MAX_REPORT_COUNTS = 4_096;

export interface TerminalAgentRuntime {
  listWorkspaces(options?: { includeHerdr?: boolean }): Promise<TerminalWorkspace[]>;
  ensureWorkspace(input?: { projectId?: string }): Promise<TerminalWorkspace>;
  createTab(workspaceId: string, input: { tabId?: string; name: string; cwd: string; command?: string[]; accessScope?: TerminalTab["accessScope"] }): Promise<TerminalTab>;
  terminateTab(ref: TerminalRef, expectedIncarnation?: string): Promise<void>;
  getSnapshot(ref: TerminalRef): Promise<unknown>;
  captureScreen?(ref: TerminalRef, lines: number): Promise<unknown>;
  resolvePane?(input: { sessionName: string; paneId: string }): Promise<TerminalRef | null>;
}

export const TerminalCallerSchema = z.object({
  // zellij's own name for the caller's session: logical, or physical on customer VPSes.
  sessionName: z.string().regex(/^matrix-(?:w-|rt_)[0-9a-f]{32}$/),
  paneId: z.string().regex(/^[0-9]{1,9}$/),
}).strict();
export type TerminalCaller = z.infer<typeof TerminalCallerSchema>;

export const TerminalLabelsSchema = z.record(TerminalLabelKeySchema, TerminalLabelValueSchema)
  .refine((labels) => Object.keys(labels).length <= MAX_TERMINAL_LABELS, { message: "Too many labels" });

type FirstMessageAdmission = (send: () => Promise<TerminalFirstMessage>) => Promise<TerminalFirstMessage>;

export interface TerminalRunInput {
  projectId?: string;
  name: string;
  cwd: string;
  argv?: string[];
  template?: string;
  task?: string;
  parent?: TerminalRef;
  caller?: TerminalCaller;
  noParent?: boolean;
  outliveParent?: boolean;
  labels?: Record<string, string>;
  /** Private origin of the admitted terminal spawn route. Agents.spawn already records its own nodes. */
  lineageOrigin?: "user" | "agent";
  /** Binds a confined spawn to the physical terminal that was admitted. */
  expectedParentIncarnation?: string;
  /**
   * The id the tab is created under. A caller that derives it from its own request can find
   * the tab again from the moment it exists, with no label or record written yet.
   */
  tabId?: string;
  /** Longest wait for the agent to be ready for its task (1 to 60 s; default 60 s). */
  readyTimeoutMs?: number;
  /** Called once the tab exists and is registered, before its first message (spec 2782 SPN-1: spawn answers at once). */
  onStarted?: (started: { ref: TerminalRef; tab: TerminalTab; parent?: TerminalRef }) => void;
}

export interface TerminalRunResult {
  ref: TerminalRef;
  tab: TerminalTab;
  parent?: TerminalRef;
  firstMessage?: TerminalFirstMessage;
}

export interface TerminalLineageEndpoint {
  ref: TerminalRef;
  incarnation: string;
  name: string;
  harness: string | null;
}

export interface TerminalSpawnLineage {
  parent: TerminalLineageEndpoint;
  child: TerminalLineageEndpoint;
  createdBy: "user" | "agent";
  outliveParent: boolean;
}

type TerminalLineageObserver = {
  record: (lineage: TerminalSpawnLineage, signal: AbortSignal) => Promise<void>;
  controller: AbortController;
};

function liveLineageEndpoint(ref: TerminalRef, tab: TerminalTab | undefined): TerminalLineageEndpoint | null {
  if (!tab?.incarnation || tab.accessScope !== "owner" || (tab.status !== "running" && tab.status !== "idle")) return null;
  return { ref, incarnation: tab.incarnation, name: tab.name, harness: tab.agent?.providerId ?? null };
}

/** Refused by the wait graph: waiting here would close a cycle (spec 2782 LIV-4). */
export class TerminalWaitCycleError extends Error {
  constructor(readonly cycle: readonly string[]) {
    super("wait_cycle");
    this.name = "TerminalWaitCycleError";
  }
}

/**
 * Sees every child wait (spec 2782 LIV-3): registers the parent→child edges before the
 * wait and returns their release. Throwing TerminalWaitCycleError refuses the wait.
 */
export type TerminalWaitObserver = (parent: TerminalRef, children: readonly TerminalRef[]) => Promise<() => Promise<void>>;

export { terminalAgentEnvelope } from "./envelope.js";
import { terminalAgentEnvelope } from "./envelope.js";

/**
 * Agents in terminals, Herdr style: start one from a command or template with a
 * first task, remember its parent and labels, let children report back, and
 * wait for children. Tab lifecycles stay in the terminal runtime.
 */
export function createTerminalAgents(options: {
  runtime: TerminalAgentRuntime;
  verbs: TerminalAgentVerbs;
  status: TerminalAgentStatusSource;
  registry: TerminalAgentRegistry;
  templates: TerminalTemplates;
  /** Project admission for writes into an existing workspace (collaboration fences). */
  admitWorkspace?: <T>(workspaceId: string, operation: () => Promise<T>) => Promise<T>;
  now?: () => number;
  sleep?: (ms: number) => Promise<void>;
}) {
  const now = options.now ?? Date.now;
  const admitWorkspace = options.admitWorkspace ?? (<T>(_workspaceId: string, operation: () => Promise<T>) => operation());
  const sleep = options.sleep ?? ((ms: number) => delay(ms).then(() => undefined));
  let waitObserver: TerminalWaitObserver | null = null;
  let lineageObserver: TerminalLineageObserver | null = null;

  async function findTab(ref: TerminalRef, workspaces?: readonly TerminalWorkspace[]): Promise<TerminalTab | undefined> {
    const workspace = (workspaces ?? await options.runtime.listWorkspaces()).find((candidate) => candidate.id === ref.workspaceId);
    const tab = workspace?.tabs.find((candidate) => candidate.id === ref.tabId);
    return tab?.accessScope === "owner" ? tab : undefined;
  }

  async function resolveCaller(caller: TerminalCaller | undefined): Promise<TerminalRef | undefined> {
    if (!caller || !options.runtime.resolvePane) return undefined;
    const ref = await options.runtime.resolvePane(caller);
    return ref && await findTab(ref) ? ref : undefined;
  }

  async function screenText(ref: TerminalRef): Promise<string> {
    // The live screen first: zellij stops updating the snapshot of a tab nobody views.
    const live = await captureTerminalScreen(options.runtime, ref, 0);
    if (live) return live.viewport.join("\n");
    const parsed = z.object({ viewport: z.array(z.string()).max(200) }).safeParse(await options.runtime.getSnapshot(ref));
    return parsed.success ? parsed.data.viewport.join("\n") : "";
  }

  /** Wait until a just-started agent can take input, then send its first message once. */
  async function deliverFirstMessage(
    ref: TerminalRef, text: string, readyTimeoutMs: number, admit: FirstMessageAdmission = (send) => send(),
  ): Promise<TerminalFirstMessage> {
    const started = now();
    let screen = "";
    let screenSince = now();
    let failures = 0;
    while (now() - started < readyTimeoutMs) {
      let tab: TerminalTab | undefined;
      let status: TerminalAgentStatus | undefined;
      let current: string;
      try {
        tab = await findTab(ref);
        status = tab ? (await options.status.get(ref))?.status : undefined;
        current = tab ? await screenText(ref) : "";
      } catch (error: unknown) {
        // A busy or restarting runtime is not a verdict on the helper: look again until
        // the deadline. Logged once per launch so the cause shows up without flooding.
        if (failures === 0) {
          console.warn("[gateway] terminal readiness check failed", error instanceof Error ? error.name : "unknown_error");
        }
        failures += 1;
        await sleep(READY_POLL_MS);
        continue;
      }
      if (!tab || tab.status === "exited" || tab.status === "failed") return { sent: false, reason: "finished" };
      if (status === "blocked") return { sent: false, reason: "blocked" };
      if (current !== screen) {
        screen = current;
        screenSince = now();
      }
      const settled = current.trim() !== "" && now() - screenSince >= SCREEN_SETTLE_MS;
      if (status === "idle" || status === "done" || (status === undefined && settled)) {
        try {
          return await admit(async () => {
            // Admission and the wait for a person's draft both count toward the launch deadline.
            const remaining = readyTimeoutMs - (now() - started);
            if (remaining <= 0) return { sent: false, reason: "not_ready" };
            await options.verbs.send(ref, { text, maxHoldMs: remaining });
            return { sent: true };
          });
        } catch (error: unknown) {
          if (error instanceof TerminalAgentVerbError) {
            return { sent: false, reason: error.code === "blocked" ? "blocked" : error.code === "finished" ? "finished" : "failed" };
          }
          console.warn("[gateway] terminal first message failed", error instanceof Error ? error.name : "unknown_error");
          // It may still have arrived: record a failure, never resend blindly.
          return { sent: false, reason: "failed" };
        }
      }
      await sleep(READY_POLL_MS);
    }
    return { sent: false, reason: "not_ready" };
  }

  // Closing ends child waits and pending parent notes.
  const closing = new AbortController();
  const lineageQueue = createTerminalLineageQueue(closing.signal);
  const activeChildWaits = new Set<Promise<unknown>>();
  // How many reports each child has sent; bounded, oldest first out.
  const reportCounts = new Map<string, number>();
  const countReport = (child: TerminalRef) => {
    const key = terminalRefKey(child);
    const next = (reportCounts.get(key) ?? 0) + 1;
    reportCounts.delete(key);
    reportCounts.set(key, next);
    while (reportCounts.size > MAX_REPORT_COUNTS) {
      const oldest = reportCounts.keys().next().value;
      if (oldest === undefined) break;
      reportCounts.delete(oldest);
    }
  };
  // Child waits in progress: bounded, released when each wait ends.
  const childWaits = new Map<string, number>();
  let childWaitTotal = 0;
  const waitForChildren = createChildWaitPoller({ ...options, now, sleep, reportCounts, closing: closing.signal });

  async function startRegisteredTerminal(input: TerminalRunInput, parent: TerminalRef | undefined, template: Awaited<ReturnType<TerminalTemplates["get"]>>) {
    const workspace = await options.runtime.ensureWorkspace(input.projectId ? { projectId: input.projectId } : {});
    if (input.expectedParentIncarnation
      && (!parent || liveLineageEndpoint(parent, await findTab(parent))?.incarnation !== input.expectedParentIncarnation)) {
      throw new TerminalAgentVerbError("not_found");
    }
    const command = template ? ["sh", "-lc", template.command] : input.argv;
    const tab = await options.runtime.createTab(workspace.id, {
      ...(input.tabId ? { tabId: input.tabId } : {}),
      name: input.name,
      cwd: input.cwd,
      accessScope: "owner",
      ...(command ? { command } : {}),
    });
    const ref = { workspaceId: workspace.id, tabId: tab.id };
    try {
      await options.registry.upsert(ref, (current) => ({
        ...current,
        ...(tab.incarnation ? { incarnation: tab.incarnation } : {}),
        labels: { ...current.labels, ...input.labels },
        ...(parent ? { parent } : {}),
        outliveParent: input.outliveParent === true,
        ...(template ? { template: template.name } : {}),
      }));
    } catch (error: unknown) {
      // An unregistered helper would run with no parent or cleanup, and a retry would
      // start a second copy: end exactly this incarnation, then report the failure.
      await options.runtime.terminateTab(ref, tab.incarnation).catch((cleanupError: unknown) => {
        console.warn("[gateway] terminal launch cleanup failed", cleanupError instanceof Error ? cleanupError.name : "unknown_error");
      });
      throw error;
    }
    return { ref, tab };
  }

  return {
    async run(input: TerminalRunInput, admitFirstMessage?: FirstMessageAdmission): Promise<TerminalRunResult> {
      const template = input.template ? await options.templates.get(input.template) : undefined;
      if (input.template && !template) throw new TerminalAgentVerbError("not_found");
      if (input.template && input.argv) throw new TerminalAgentVerbError("invalid_request");
      let parent: TerminalRef | undefined;
      if (!input.noParent) {
        if (input.parent) {
          if (!await findTab(input.parent)) throw new TerminalAgentVerbError("not_found");
          parent = TerminalRefSchema.parse(input.parent);
        } else {
          parent = await resolveCaller(input.caller);
        }
      }
      const parentTab = parent ? await findTab(parent) : undefined;
      if (input.expectedParentIncarnation && parentTab?.incarnation !== input.expectedParentIncarnation) {
        throw new TerminalAgentVerbError("not_found");
      }
      const observer = lineageObserver;
      const lineage = input.lineageOrigin && observer && parent && liveLineageEndpoint(parent, parentTab);
      // Build and bound the first message before anything is started: a task that
      // does not fit is refused instead of being cut short.
      const task = [template?.body, input.task].filter((part): part is string => Boolean(part?.trim())).join("\n\n");
      const wrapped = task && parent && parentTab
        ? terminalAgentEnvelope({ tabId: parent.tabId, name: parentTab.name }, task, "matrix shell report when done or stuck")
        : task;
      if (wrapped.length > MAX_FIRST_MESSAGE_CHARS) throw new TerminalAgentVerbError("invalid_request");
      const createdBy = input.lineageOrigin;
      const finishLineage = lineage ? lineageQueue.reserve() : null;
      const { ref, tab } = await startRegisteredTerminal(input, parent, template).catch((error: unknown) => {
        finishLineage?.();
        throw error;
      });
      if (finishLineage && lineage && observer && createdBy) {
        finishLineage(async (jobSignal) => {
          const signal = AbortSignal.any([jobSignal, observer.controller.signal]);
          if (signal.aborted) return;
          const current = await options.runtime.listWorkspaces();
          const liveParent = liveLineageEndpoint(lineage.ref, await findTab(lineage.ref, current));
          const child = liveLineageEndpoint(ref, await findTab(ref, current));
          if (liveParent?.incarnation === lineage.incarnation && child && child.incarnation === tab.incarnation && !signal.aborted) {
            await observer.record({ parent: liveParent, child, createdBy, outliveParent: input.outliveParent === true }, signal);
          }
        });
      }
      try {
        input.onStarted?.({ ref, tab, ...(parent ? { parent } : {}) });
      } catch (error: unknown) {
        console.warn("[gateway] terminal run start listener failed", error instanceof Error ? error.name : "unknown_error");
      }
      if (!wrapped) return { ref, tab, ...(parent ? { parent } : {}) };
      // A caller with its own request deadline (hosted MCP) shortens the readiness wait.
      const readyTimeoutMs = Math.min(READY_TIMEOUT_MS, Math.max(1_000, input.readyTimeoutMs ?? READY_TIMEOUT_MS));
      // The helper is running and registered: from here on a failure is reported in
      // `firstMessage`, never as a failed run that a caller would retry.
      const firstMessage = await deliverFirstMessage(ref, wrapped, readyTimeoutMs, admitFirstMessage).catch((error: unknown): TerminalFirstMessage => {
        // Send failures are handled inside; this is a readiness check, so nothing was sent.
        console.warn("[gateway] terminal readiness check failed", error instanceof Error ? error.name : "unknown_error");
        return { sent: false, reason: "not_ready" };
      });
      await options.registry.upsert(ref, (current) => ({ ...current, firstMessage })).catch((error: unknown) => {
        console.warn("[gateway] terminal first message record failed", error instanceof Error ? error.name : "unknown_error");
      });
      return { ref, tab, ...(parent ? { parent } : {}), firstMessage };
    },

    /** Ends this tab (spec 2782 SES-1 "Stop agent"); a tab that is already gone is a no-op. */
    async stop(ref: TerminalRef, expectedIncarnation?: string): Promise<void> {
      const tab = await findTab(ref);
      if (!tab) return;
      if (expectedIncarnation !== undefined && tab.incarnation !== expectedIncarnation) throw new TerminalAgentVerbError("not_found");
      await admitWorkspace(ref.workspaceId, () => options.runtime.terminateTab(ref, expectedIncarnation ?? tab.incarnation));
    },

        async describe(ref: TerminalRef): Promise<TerminalAgentRecord | undefined> {
      return options.registry.get(ref);
    },

    /** Tabs that still run and carry this label, with the incarnation that was labelled (spec 2782: a launch found by its request id). */
    async findByLabel(key: string, value: string): Promise<Array<{ ref: TerminalRef; incarnation?: string }>> {
      const found: Array<{ ref: TerminalRef; incarnation?: string }> = [];
      for (const record of await options.registry.list()) {
        if (record.labels[key] !== value) continue;
        const tab = await findTab(record.ref);
        if (!tab || tab.status === "exited" || tab.status === "failed" || (record.incarnation && tab.incarnation !== record.incarnation)) continue;
        found.push({ ref: record.ref, ...(record.incarnation ? { incarnation: record.incarnation } : {}) });
      }
      return found;
    },

    async label(ref: TerminalRef, input: { set?: Record<string, string>; remove?: string[] }): Promise<TerminalAgentRecord> {
      if (!await findTab(ref)) throw new TerminalAgentVerbError("not_found");
      const set = TerminalLabelsSchema.parse(input.set ?? {});
      const remove = z.array(TerminalLabelKeySchema).max(MAX_TERMINAL_LABELS).parse(input.remove ?? []);
      return options.registry.upsert(ref, (current) => {
        const labels = { ...current.labels, ...set };
        for (const key of remove) delete labels[key];
        return { ...current, labels };
      });
    },

    /** Send a child's report to the parent that started it, tagged with the child. */
    async reportToParent(input: { caller: TerminalCaller; text: string }): Promise<{ sent: true; parent: TerminalRef }> {
      if (input.text.length > TERMINAL_REPORT_MAX_CHARS) throw new TerminalAgentVerbError("invalid_request");
      const child = await resolveCaller(input.caller);
      if (!child) throw new TerminalAgentVerbError("not_found");
      const record = await options.registry.get(child);
      const childTab = await findTab(child);
      if (!record?.parent || !childTab) throw new TerminalAgentVerbError("not_found");
      const parent = record.parent;
      await admitWorkspace(parent.workspaceId, () => options.verbs.send(parent, {
        text: terminalAgentEnvelope({ tabId: child.tabId, name: childTab.name }, input.text),
      }));
      countReport(child);
      return { sent: true, parent };
    },

    async resolveCaller(caller: TerminalCaller): Promise<TerminalRef | undefined> {
      return resolveCaller(caller);
    },

    /** How many reports each child of `parent` has sent since the gateway started, by `workspaceId:tabId`. Read-only. */
    async childReportCounts(parent: TerminalRef): Promise<ReadonlyMap<string, number>> {
      const counts = new Map<string, number>();
      for (const child of await options.registry.children(parent)) {
        const key = terminalRefKey(child.ref);
        counts.set(key, reportCounts.get(key) ?? 0);
      }
      return counts;
    },

    /** `resolveCaller` with the runtime's incarnation of that tab, so a reused tab id is not mistaken for the tab before it. */
    async resolveCallerTab(caller: TerminalCaller): Promise<(TerminalRef & { incarnation?: string }) | undefined> {
      const ref = await resolveCaller(caller);
      const tab = ref ? await findTab(ref) : undefined;
      return ref && tab ? { ...ref, ...(tab.incarnation ? { incarnation: tab.incarnation } : {}) } : undefined;
    },

    /** Herdr's `wait --children any|all` for one parent. */
    waitChildren(parent: TerminalRef, input: {
      mode: "any" | "all"; timeoutMs: number; signal?: AbortSignal; cursor?: string;
    }): Promise<TerminalChildrenWaitResult> {
      const key = terminalRefKey(parent);
      const forParent = childWaits.get(key) ?? 0;
      if (childWaitTotal >= MAX_CHILD_WAITS || forParent >= MAX_CHILD_WAITS_PER_PARENT) {
        return Promise.reject(new TerminalWaitCapacityError());
      }
      childWaitTotal += 1;
      childWaits.set(key, forParent + 1);
      const observer = waitObserver;
      const wait = (async () => {
        // The wait graph sees the edges for exactly as long as the wait runs.
        const release = observer ? await observer(parent, (await options.registry.children(parent)).map((child) => child.ref)) : null;
        try {
          return await waitForChildren(parent, input);
        } finally {
          await release?.().catch((error: unknown) => {
            console.warn("[gateway] wait edge release failed", error instanceof Error ? error.name : "unknown_error");
          });
        }
      })().finally(() => {
        childWaitTotal -= 1;
        activeChildWaits.delete(wait);
        const left = (childWaits.get(key) ?? 1) - 1;
        if (left <= 0) childWaits.delete(key);
        else childWaits.set(key, left);
      });
      activeChildWaits.add(wait);
      return wait;
    },

    /** Spec 2782 LIV-3: one observer (the agents wait graph); returns its removal. */
    observeWaits(observer: TerminalWaitObserver): () => void {
      waitObserver = observer;
      return () => { if (waitObserver === observer) waitObserver = null; };
    },

    observeLineage(record: TerminalLineageObserver["record"]): () => void {
      lineageObserver?.controller.abort();
      const observer = { record, controller: new AbortController() };
      lineageObserver = observer;
      return () => {
        observer.controller.abort();
        if (lineageObserver === observer) lineageObserver = null;
      };
    },

    /** Ends child waits (as timeouts) and pending parent notes; resolves once the waits returned. */
    async close(): Promise<void> {
      closing.abort();
      await Promise.allSettled([...activeChildWaits, lineageQueue.settled()]);
    },


    /**
     * One supervision pass: end children whose parent ended (unless they outlive it),
     * note blocked/errored/exited children to their parent, and prune dead records.
     */
    async supervise(state: Map<string, string>): Promise<void> {
      const tabKeys = async () => {
        const live = new Map<string, TerminalTab>();
        const all = new Set<string>();
        // Every listed tab's name, finished ones included: a note about an exited helper names it.
        const names = new Map<string, string>();
        const exitCodes = new Map<string, number>();
        for (const workspace of await options.runtime.listWorkspaces()) {
          for (const tab of workspace.tabs) {
            const key = terminalRefKey({ workspaceId: workspace.id, tabId: tab.id });
            all.add(key);
            names.set(key, tab.name);
            if (typeof tab.exitCode === "number") exitCodes.set(key, tab.exitCode);
            if (tab.status !== "exited" && tab.status !== "failed") live.set(key, tab);
          }
        }
        return { live, all, names, exitCodes };
      };
      const { live, all, names, exitCodes } = await tabKeys();
      const records = await options.registry.list();
      const statuses = await options.status.list();
      // Records kept even though their tab is gone: a note to the parent is still owed.
      const pending = new Set<string>();
      const note = async (record: TerminalAgentRecord, key: string, name: string, text: string) => {
        const parent = record.parent!;
        try {
          await admitWorkspace(parent.workspaceId, () => options.verbs.send(parent, {
            text: terminalAgentEnvelope({ tabId: record.ref.tabId, name }, text),
            // A person typing in the parent keeps the note pending; it never holds the pass.
            maxHoldMs: NOTE_HOLD_MS,
            deferWhileTyping: true,
            signal: closing.signal,
          }));
          return true;
        } catch (error: unknown) {
          // A blocked, busy or fenced parent keeps the note pending for the next pass.
          if (!(error instanceof TerminalAgentVerbError)) {
            console.warn("[gateway] terminal parent note failed", error instanceof Error ? error.name : "unknown_error");
          }
          state.delete(key);
          return false;
        }
      };
      for (const record of records) {
        if (!record.parent) continue;
        const key = terminalRefKey(record.ref);
        const childTab = live.get(key);
        const parentKey = terminalRefKey(record.parent);
        if (!live.has(parentKey)) {
          if (childTab && !record.outliveParent) {
            await admitWorkspace(record.ref.workspaceId, () => options.runtime.terminateTab(record.ref, record.incarnation))
              .catch((error: unknown) => {
                console.warn("[gateway] terminal child cleanup failed", error instanceof Error ? error.name : "unknown_error");
              });
          }
          continue;
        }
        const word = !all.has(key) ? "removed" : childTab ? statuses.get(key)?.status : "exited";
        // In-memory state is lost on a gateway restart; the record keeps the last word
        // noted to the parent, so a delivered note is never typed into it again.
        const previous = state.get(key) ?? record.noted;
        if (word) state.set(key, word);
        if (!word || word === previous) continue;
        if (record.noted && word !== "blocked" && word !== "error" && word !== "exited" && word !== "removed") {
          // A new turn: a later blocked or error is news again.
          await options.registry.upsert(record.ref, ({ noted: _noted, ...current }) => current).catch((error: unknown) => {
            console.warn("[gateway] terminal note record failed", error instanceof Error ? error.name : "unknown_error");
          });
        }
        // A removed child that already reported its exit needs no second note.
        if (word === "removed" && previous === "exited") continue;
        if (word !== "blocked" && word !== "error" && word !== "exited" && word !== "removed") continue;
        const name = childTab?.name ?? names.get(key) ?? record.ref.tabId;
        const exitCode = exitCodes.get(key);
        const text = word === "exited" || word === "removed"
          ? exitCode === undefined ? "exited" : `exited with code ${exitCode}`
          : word === "blocked" ? "is blocked and needs a person; read its screen" : "reported an error; read its screen";
        if (await note(record, key, name, text)) {
          await options.registry.upsert(record.ref, (current) => ({ ...current, noted: word })).catch((error: unknown) => {
            console.warn("[gateway] terminal note record failed", error instanceof Error ? error.name : "unknown_error");
          });
        } else if (word === "removed") {
          pending.add(key);
        }
      }
      // List again right before pruning: a tab created during this pass keeps its record,
      // and so does any record younger than the grace period.
      const fresh = await tabKeys();
      const keep = new Set([...all, ...fresh.all, ...pending]);
      const cutoff = now() - PRUNE_GRACE_MS;
      for (const record of await options.registry.list()) {
        if (Date.parse(record.createdAt) > cutoff) keep.add(terminalRefKey(record.ref));
      }
      for (const key of state.keys()) if (!keep.has(key)) state.delete(key);
      await options.registry.prune(keep);
    },
  };
}

export type TerminalAgents = ReturnType<typeof createTerminalAgents>;
