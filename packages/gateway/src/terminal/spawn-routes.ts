// Spawn primitives for other workstreams (spec 2772 X1–X3; WS-4 builds 80.1–80.7
// and the 39.5 verbs on them). Owner-only, studio_v2_terminals gated; a caller that is
// not the owner in person (an agent's credential) acts only as the terminal the gateway
// verified it runs in, and stays in that terminal's space (agent-space.ts):
//   POST /api/terminal/spawn  start a labelled child with a lifetime and a placement
//   POST /api/terminal/wait   wait on children or targets, refused if it closes a cycle
//   POST /api/terminal/send   send to one terminal or up to 16 by label, tagged with the sender
import { setTimeout as delay } from "node:timers/promises";
import { Hono, type Context } from "hono";
import { bodyLimit } from "hono/body-limit";
import type { TerminalRef, TerminalWorkspace } from "@matrix-os/contracts";
import {
  TERMINAL_SPAWN_MAX_LABELS,
  TerminalSendRequestSchema,
  TerminalSpawnRequestSchema,
  TerminalWaitRequestSchema,
} from "@matrix-os/contracts/terminal-engine";
import { TerminalRuntimeError } from "@matrix-os/terminal-runtime";
import { ProjectFenceError } from "../collaboration/project-fence.js";
import { isRequestPrincipalError, mapRequestPrincipalError, type RequestPrincipal } from "../request-principal.js";
import { createRateLimiter, type RateLimiter } from "../security/rate-limiter.js";
import { terminalRuntimeOwnerAccess, type TerminalWorkspaceProjectAdmission } from "../shell/workspace-routes.js";
import {
  terminalAgentEnvelope,
  TerminalLabelsSchema,
  type TerminalChildrenWaitResult,
  type TerminalRunInput,
  type TerminalRunResult,
} from "../terminal-agent/agents.js";
import type { TerminalAgentRecord } from "../terminal-agent/registry.js";
import { reportPredatesSend, type TerminalAgentStatusSource } from "../terminal-agent/status-source.js";
import { TERMINAL_SEND_TEXT_MAX_CHARS, TerminalAgentVerbError, type TerminalAgentStatus } from "../terminal-agent/verbs.js";
import { TERMINAL_WAIT_MAX_MS as WAIT_CHECK_IN_MAX_MS, TerminalWaitCapacityError, type TerminalWaitResult } from "../terminal-agent/wait.js";
import { agentSpace, isOwnerSession, type AgentSpace } from "./agent-space.js";
import { advanceChildBaseline, ChildWaitCursors, observeChildStatus, statusEvents, takeChildReport, type ChildFact, type WaitUntil } from "./child-wait.js";
import { studioV2TerminalsEnabled } from "./studio-v2-flag.js";
import { WaitCapacityError, WaitCycleError, WaitGraph, type OpenWaitHandle } from "./wait-graph.js";

const SPAWN_BODY_LIMIT = 16 * 1024;
// Fits the largest valid wait: a waiter, 16 targets (~90 bytes each), `until` and `timeoutMs`.
const WAIT_BODY_LIMIT = 4 * 1024;
const SEND_BODY_LIMIT = 64 * 1024;
const MAX_SEND_TARGETS = 16;
// A target that stopped in a state the caller did not ask for is checked again this often.
const RECHECK_MS = 1_000;

function targetEvents(result: TerminalWaitResult): WaitUntil[] {
  if (result.reason === "exited") return ["exit"];
  if (result.reason === "stopped") return statusEvents(result.status);
  return [];
}

/** A children wait checks in this often, so the edges follow children added during the wait. */
const CHILD_WAIT_CHUNK_MS = 5_000;
// A report is the child telling its parent it is done or stuck; it does not say which.
const REPORT_EVENTS: readonly WaitUntil[] = ["done", "blocked", "needs-you"];
// The agent waits' grace: a status reported before the child's latest task is the previous turn's.
const SEND_TURN_GRACE_MS = 15_000;

type ChildrenWaitResult =
  | { reason: "changed"; child: TerminalRef; status?: TerminalAgentStatus; exited?: true; reported?: true }
  | { reason: "timeout" | "none" | "idle" };
/** `cursor`: pass it to the next wait, so events this one did not return are still news. */
interface ChildrenWaitOutcome { result: ChildrenWaitResult; cursor?: string }

interface TargetOutcome { target: TerminalRef; result: TerminalWaitResult; matched: boolean }

export interface TerminalSpawnDeps {
  agents: {
    run(input: TerminalRunInput): Promise<TerminalRunResult>;
    childReportCounts?(parent: TerminalRef): Promise<ReadonlyMap<string, number>>;
    waitChildren(parent: TerminalRef, input: {
      mode: "any" | "all"; timeoutMs: number; signal?: AbortSignal; cursor?: string;
    }): Promise<TerminalChildrenWaitResult>;
  };
  verbs: { send(ref: TerminalRef, input: { text: string; signal?: AbortSignal }): Promise<{ sent: true; heldMs: number }> };
  /** One check-in waits at most WAIT_CHECK_IN_MAX_MS; longer waits check in again until their deadline. */
  waiter: { wait(ref: TerminalRef, input: { timeoutMs?: number; signal?: AbortSignal }): Promise<TerminalWaitResult> };
  /** Read-only view of the agent registry: labels and parents. */
  registry: { list(): Promise<TerminalAgentRecord[]>; children(parent: TerminalRef): Promise<TerminalAgentRecord[]> };
  /** Read-only facts a children wait compares: which terminals run, and each agent's status. */
  workspaces: { list(): Promise<TerminalWorkspace[]> };
  status: Pick<TerminalAgentStatusSource, "list" | "sentAt">;
  cursors?: ChildWaitCursors;
  /** The same project fences as the agent routes: launches by project, sends by workspace. */
  projectAdmission: TerminalWorkspaceProjectAdmission;
  getPrincipal(context: Context): RequestPrincipal;
  /**
   * The terminal an agent caller runs in, as the gateway verified it from the caller's
   * credential; never read from anything the caller can choose (body, query, headers
   * it sets itself). Without it, or when it returns undefined, agent callers are refused.
   */
  agentTerminal?(context: Context, principal: RequestPrincipal): TerminalRef | undefined | Promise<TerminalRef | undefined>;
  terminalOwnerIds: readonly string[];
  enabled?: () => boolean | Promise<boolean>;
  rateLimiter?: RateLimiter;
  graph?: WaitGraph;
  now?: () => number;
  sleep?: (ms: number, signal: AbortSignal) => Promise<void>;
}

function refKey(ref: TerminalRef): string {
  return `${ref.workspaceId}:${ref.tabId}`;
}

function fromKey(key: string): TerminalRef {
  const [workspaceId, tabId] = key.split(":");
  return { workspaceId: workspaceId!, tabId: tabId! };
}

function verbStatus(error: TerminalAgentVerbError): 400 | 404 | 409 {
  if (error.code === "invalid_request") return 400;
  if (error.code === "not_found") return 404;
  // finished, blocked, cancelled: the terminal is in a state that refuses this now.
  return 409;
}

export function createTerminalSpawnRoutes(deps: TerminalSpawnDeps): Hono {
  const app = new Hono();
  const enabled = deps.enabled ?? (() => studioV2TerminalsEnabled());
  const limiter = deps.rateLimiter ?? createRateLimiter({ maxAttempts: 120, windowMs: 60_000, lockoutMs: 10_000, maxKeys: 1_000 });
  const graph = deps.graph ?? new WaitGraph();
  const now = deps.now ?? Date.now;
  const cursors = deps.cursors ?? new ChildWaitCursors(now);
  const sleep = deps.sleep ?? ((ms: number, signal: AbortSignal) => delay(ms, undefined, { signal }).then(
    () => undefined,
    (error: unknown) => {
      if (error instanceof Error && error.name === "AbortError") return;
      throw error;
    },
  ));
  const limit = (maxSize: number) => bodyLimit({ maxSize, onError: (c) => c.json({ error: "invalid_request" }, 413) });

  async function admit(c: Context, schema: { safeParse(value: unknown): { success: true; data: unknown } | { success: false } }) {
    if (!(await enabled())) return { response: c.json({ error: "unavailable" }, 503) };
    let principal: RequestPrincipal;
    try {
      principal = deps.getPrincipal(c);
    } catch (error: unknown) {
      if (!isRequestPrincipalError(error)) throw error;
      const mapped = mapRequestPrincipalError(error);
      if (mapped.log) console.error("[terminal-spawn] principal misconfigured:", error.name);
      return { response: c.json(mapped.body, mapped.status) };
    }
    const access = terminalRuntimeOwnerAccess(principal, deps.terminalOwnerIds);
    if (access === "unavailable") return { response: c.json({ error: "misconfigured" }, 503) };
    if (access !== "allowed") return { response: c.json({ error: "forbidden" }, 403) };
    if (!limiter.check(principal.userId)) return { response: c.json({ error: "rate_limited" }, 429, { "Retry-After": "10" }) };
    let body: unknown;
    try {
      body = await c.req.json();
    } catch (error: unknown) {
      if (error instanceof SyntaxError) return { response: c.json({ error: "invalid_request" }, 400) };
      throw error;
    }
    const parsed = schema.safeParse(body);
    if (!parsed.success) return { response: c.json({ error: "invalid_request" }, 400) };
    return { data: parsed.data, principal, agent: !isOwnerSession(c, principal) };
  }

  /**
   * The space the caller is confined to. An owner session has none (undefined). An
   * agent caller is the terminal its credential was verified for: it must name exactly
   * that terminal as `named` (its parent, waiter or sender) and stays in that terminal's
   * workspace. Null, which every route answers with 403, when no terminal was verified,
   * when `named` is missing or another terminal, or when the terminal is not running.
   */
  async function callerSpace(
    c: Context, admitted: { agent: boolean; principal: RequestPrincipal }, named: TerminalRef | undefined,
  ): Promise<AgentSpace | null | undefined> {
    if (!admitted.agent) return undefined;
    const self = await deps.agentTerminal?.(c, admitted.principal);
    if (!self || !named || refKey(named) !== refKey(self)) return null;
    return agentSpace(await deps.workspaces.list(), self);
  }

  function failure(c: Context, error: unknown, label: string) {
    if (error instanceof TerminalAgentVerbError) return c.json({ error: error.code }, verbStatus(error));
    if (error instanceof TerminalWaitCapacityError) return c.json({ error: "rate_limited" }, 429, { "Retry-After": "10" });
    if (error instanceof TerminalRuntimeError && error.code === "not_found") return c.json({ error: "not_found" }, 404);
    if (error instanceof ProjectFenceError) {
      // A shared project refuses this work; a recovering (fenced) one refuses it for now.
      if (error.code === "invalid") return c.json({ error: "invalid_request" }, 400);
      if (error.code === "capacity") return c.json({ error: "rate_limited" }, 429, { "Retry-After": "10" });
      if (error.code === "not_found" || error.code === "conflict" || error.code === "scope_required") {
        return c.json({ error: "forbidden" }, 403);
      }
      return c.json({ error: "runtime_unavailable" }, 503);
    }
    console.error(`[terminal-spawn] ${label} failed:`, error instanceof Error ? error.name : "UnknownError");
    return c.json({ error: "runtime_unavailable" }, 503);
  }

  app.post("/spawn", limit(SPAWN_BODY_LIMIT), async (c) => {
    const admitted = await admit(c, TerminalSpawnRequestSchema);
    if ("response" in admitted) return admitted.response;
    const request = TerminalSpawnRequestSchema.parse(admitted.data);
    if (Object.keys(request.labels).some((key) => key.startsWith("matrix."))) {
      return c.json({ error: "invalid_request" }, 400);
    }
    // Matrix's own facts ride as reserved labels so every client renders the split or tab (X1).
    const labels: Record<string, string> = {
      ...request.labels,
      "matrix.lifetime": request.lifetime,
      "matrix.focus": request.focus ? "true" : "false",
      ...(request.placement ? { "matrix.placement": request.placement } : {}),
    };
    // The registry's own label check, before anything starts: a label it would refuse
    // after the terminal exists must never start a command.
    if (!TerminalLabelsSchema.safeParse(labels).success) return c.json({ error: "invalid_request" }, 400);
    try {
      // An agent's child starts in the agent's own space: its own terminal is the parent.
      const space = await callerSpace(c, admitted, request.parent);
      if (space === null) return c.json({ error: "forbidden" }, 403);
      if (space && request.projectId !== undefined && request.projectId !== space.projectId) return c.json({ error: "forbidden" }, 403);
      const projectId = space ? space.projectId : request.projectId;
      const result = await deps.projectAdmission.withProject(admitted.principal.userId, projectId, "run", () => deps.agents.run({
        name: request.name,
        cwd: request.cwd,
        ...(request.argv ? { argv: request.argv } : {}),
        ...(request.template ? { template: request.template } : {}),
        ...(request.task ? { task: request.task } : {}),
        ...(projectId ? { projectId } : {}),
        ...(request.parent ? { parent: request.parent } : { noParent: true }),
        outliveParent: request.lifetime === "outlives-parent",
        labels,
      }));
      // The terminal started (201) either way; `firstMessage` says whether the task arrived.
      return c.json({
        ref: result.ref,
        tab: result.tab,
        ...(result.parent ? { parent: result.parent } : {}),
        labels,
        ...(result.firstMessage ? { firstMessage: result.firstMessage } : {}),
      }, 201);
    } catch (error: unknown) {
      return failure(c, error, "spawn");
    }
  });

  app.post("/wait", limit(WAIT_BODY_LIMIT), async (c) => {
    const admitted = await admit(c, TerminalWaitRequestSchema);
    if ("response" in admitted) return admitted.response;
    const request = TerminalWaitRequestSchema.parse(admitted.data);
    const waiter = refKey(request.waiter);
    let targets: string[];
    // What this caller may watch: everything for the owner, its own space for an agent.
    let watched = (_ref: TerminalRef): boolean => true;
    try {
      const space = await callerSpace(c, admitted, request.waiter);
      if (space === null) return c.json({ error: "forbidden" }, 403);
      if (space) watched = (ref) => ref.workspaceId === space.workspaceId;
      if (request.targets?.some((target) => !watched(target))) return c.json({ error: "forbidden" }, 403);
      targets = request.targets
        ? request.targets.map(refKey)
        : (await deps.registry.children(request.waiter)).filter((record) => watched(record.ref)).map((record) => refKey(record.ref));
    } catch (error: unknown) {
      return failure(c, error, "wait lookup");
    }
    let open: OpenWaitHandle;
    try {
      open = graph.begin(waiter, targets);
    } catch (error: unknown) {
      if (error instanceof WaitCycleError) return c.json({ error: "wait_cycle", cycle: error.cycle.map(fromKey) }, 409);
      if (error instanceof WaitCapacityError) return c.json({ error: "rate_limited" }, 429, { "Retry-After": "10" });
      throw error;
    }
    const until = new Set(request.until);
    const deadline = now() + request.timeoutMs;
    const controller = new AbortController();
    c.req.raw.signal?.addEventListener("abort", () => controller.abort(), { once: true });
    try {
      if (!request.targets) {
        const outcome = await waitForChildren(request.waiter, until, deadline, controller.signal, open, request.cursor, watched);
        return c.json({ kind: "children", ...outcome });
      }
      const outcome = await waitForTargets(request.targets, until, deadline, controller.signal);
      return c.json({ kind: "target", target: outcome.target, result: outcome.result });
    } catch (error: unknown) {
      if (error instanceof WaitCycleError) return c.json({ error: "wait_cycle", cycle: error.cycle.map(fromKey) }, 409);
      if (error instanceof WaitCapacityError) return c.json({ error: "rate_limited" }, 429, { "Retry-After": "10" });
      return failure(c, error, "wait");
    } finally {
      controller.abort();
      open.release();
    }
  });

  /** Each child's current facts: whether its terminal runs and what its agent last reported. */
  async function childFacts(parent: TerminalRef, children: readonly TerminalAgentRecord[]): Promise<Map<string, ChildFact>> {
    const [workspaces, statuses, counts] = await Promise.all([
      deps.workspaces.list(), deps.status.list(), deps.agents.childReportCounts?.(parent),
    ]);
    const live = new Set(workspaces.flatMap((workspace) => workspace.tabs
      .filter((tab) => tab.accessScope === "owner" && tab.status !== "exited" && tab.status !== "failed")
      .map((tab) => refKey({ workspaceId: workspace.id, tabId: tab.id }))));
    const facts = new Map<string, ChildFact>();
    for (const child of children) {
      const key = refKey(child.ref);
      const entry = statuses.get(key);
      const sentAt = deps.status.sentAt?.(child.ref);
      const previousTurn = entry !== undefined && sentAt !== undefined
        && reportPredatesSend(entry, sentAt) && now() - sentAt < SEND_TURN_GRACE_MS;
      const status = previousTurn ? "working" : entry?.status;
      facts.set(key, { ref: child.ref, live: live.has(key), ...(counts ? { reports: counts.get(key) ?? 0 } : {}), ...(status ? { status } : {}) });
    }
    return facts;
  }

  /**
   * Children until one reaches a requested event. Exits and status changes are read
   * from the facts and compared child by child (child-wait.ts), so a change the caller
   * did not ask for never hides one it did, and an event not returned yet stays news
   * for the next check-in or, through the cursor, the caller's next wait. The agent
   * service's own wait only wakes this one early and carries child reports. At each
   * check-in (CHILD_WAIT_CHUNK_MS at most) the edges follow the current children, so a
   * child added during the wait that waits on this parent is a cycle (WaitCycleError → 409).
   */
  async function waitForChildren(
    parent: TerminalRef, until: ReadonlySet<WaitUntil>, deadline: number, signal: AbortSignal, open: OpenWaitHandle,
    cursor: string | undefined, watched: (ref: TerminalRef) => boolean,
  ): Promise<ChildrenWaitOutcome> {
    const waiter = refKey(parent);
    let baseline = cursors.read(cursor, waiter);
    let serviceCursor: string | undefined;
    const end = (result: ChildrenWaitResult): ChildrenWaitOutcome => (
      { result, cursor: cursors.save(cursor, waiter, baseline ?? new Map()) }
    );
    for (;;) {
      const children = (await deps.registry.children(parent)).filter((record) => watched(record.ref));
      open.update(children.map((record) => refKey(record.ref)));
      const current = await childFacts(parent, children);
      if (baseline && REPORT_EVENTS.some((event) => until.has(event))) {
        const report = takeChildReport(baseline, current);
        if (report) {
          baseline = report.next;
          return end({ reason: "changed", child: report.child, reported: true });
        }
      }
      const step = advanceChildBaseline(baseline ?? current, current, until);
      baseline = step.next;
      if (step.match) {
        const { child, exited, status } = step.match;
        return end({ reason: "changed", child, ...(exited ? { exited } : {}), ...(status ? { status } : {}) });
      }
      if (children.length === 0) return { result: { reason: "none" } };
      const remaining = deadline - now();
      if (remaining <= 0 || signal.aborted) return end({ reason: "timeout" });
      const chunkMs = Math.min(remaining, CHILD_WAIT_CHUNK_MS);
      const chunkDeadline = now() + chunkMs;
      const result = await deps.agents.waitChildren(parent, {
        mode: "any", timeoutMs: chunkMs, signal, ...(serviceCursor ? { cursor: serviceCursor } : {}),
      });
      if (result.reason === "timeout") {
        // A check-in times out only at its deadline; an earlier timeout means the agent
        // service ended the wait (shutdown or cancel), so this wait ends too.
        if (now() < chunkDeadline) return end({ reason: "timeout" });
        serviceCursor = result.cursor;
        continue;
      }
      if (result.reason !== "changed") return { result: { reason: result.reason } };
      if (result.reported && !deps.agents.childReportCounts && baseline.has(refKey(result.child)) && REPORT_EVENTS.some((event) => until.has(event))) {
        return end({ reason: "changed", child: result.child, reported: true });
      }
      if (result.status && !result.exited) {
        // A stop the service saw arrive. The facts alone can hide it: a child that was
        // blocked, worked and blocked again reads the same as one that never moved.
        const seen = observeChildStatus(baseline, result.child, result.status, until);
        baseline = seen.next;
        if (seen.match?.status) return end({ reason: "changed", child: seen.match.child, status: seen.match.status });
      }
      // An exit, or a stop nobody asked for: the next pass reads the facts.
      serviceCursor = undefined;
    }
  }

  /**
   * One target until it reaches a requested event, checking in at most every
   * WAIT_CHECK_IN_MAX_MS until the overall deadline. A stop the caller did not ask
   * for is checked again; an exit it did not ask for ends this target's watch.
   */
  async function watchTarget(target: TerminalRef, until: ReadonlySet<WaitUntil>, deadline: number, signal: AbortSignal): Promise<TargetOutcome> {
    let lastStatus: TerminalAgentStatus | undefined;
    for (;;) {
      const remaining = deadline - now();
      if (remaining <= 0) return { target, result: { reason: "timeout", ...(lastStatus ? { status: lastStatus } : {}) }, matched: false };
      const result = await deps.waiter.wait(target, { timeoutMs: Math.min(WAIT_CHECK_IN_MAX_MS, remaining), signal });
      if (targetEvents(result).some((event) => until.has(event))) return { target, result, matched: true };
      if (result.reason === "timeout") {
        lastStatus = result.status ?? lastStatus;
        continue;
      }
      if (result.reason === "stopped") {
        lastStatus = result.status;
        await sleep(Math.min(RECHECK_MS, Math.max(0, deadline - now())), signal);
        if (signal.aborted) return { target, result: { reason: "cancelled" }, matched: false };
        continue;
      }
      // Exited without being asked for, cancelled or shut down: nothing more will come.
      return { target, result, matched: false };
    }
  }

  /** The first target to reach a requested event ends the wait; the others are released. */
  async function waitForTargets(targets: readonly TerminalRef[], until: ReadonlySet<WaitUntil>, deadline: number, signal: AbortSignal): Promise<TargetOutcome> {
    type Settled = { outcome: TargetOutcome } | { error: unknown };
    const unique = new Map(targets.map((target) => [refKey(target), target]));
    // Every watch settles to a value, so the ones still running when the wait ends never reject unhandled.
    const watches = new Map<string, Promise<Settled>>([...unique].map(([key, target]) => [key, watchTarget(target, until, deadline, signal).then(
      (outcome): Settled => ({ outcome }),
      (error: unknown): Settled => ({ error }),
    )]));
    let last: TargetOutcome | undefined;
    while (watches.size > 0) {
      const settled = await Promise.race(watches.values());
      if ("error" in settled) throw settled.error;
      const { outcome } = settled;
      watches.delete(refKey(outcome.target));
      if (outcome.matched) return outcome;
      last = outcome;
      // A timeout, cancellation or shutdown ends the whole wait; an unrequested exit only this target.
      if (outcome.result.reason !== "exited") return outcome;
    }
    return last!;
  }

  app.post("/send", limit(SEND_BODY_LIMIT), async (c) => {
    const admitted = await admit(c, TerminalSendRequestSchema);
    if ("response" in admitted) return admitted.response;
    const request = TerminalSendRequestSchema.parse(admitted.data);
    let recipients: TerminalRef[];
    let senderName = "agent";
    try {
      // An agent sends as itself (`sender`) and reaches only terminals in its own space.
      const space = await callerSpace(c, admitted, request.sender);
      if (space === null) return c.json({ error: "forbidden" }, 403);
      const reachable = (ref: TerminalRef) => !space || ref.workspaceId === space.workspaceId;
      const records = await deps.registry.list();
      if ("ref" in request.to) {
        if (!reachable(request.to.ref)) return c.json({ error: "forbidden" }, 403);
        recipients = [request.to.ref];
      } else {
        const wanted = Object.entries(request.to.labels);
        if (wanted.length === 0 || wanted.length > TERMINAL_SPAWN_MAX_LABELS) return c.json({ error: "invalid_request" }, 400);
        recipients = records
          .filter((record) => reachable(record.ref) && wanted.every(([key, value]) => record.labels[key] === value))
          .map((record) => record.ref);
        if (recipients.length > MAX_SEND_TARGETS) return c.json({ error: "invalid_request", reason: "too_many_targets" }, 400);
        if (recipients.length === 0) return c.json({ error: "not_found" }, 404);
      }
      if (request.sender) {
        const sender = records.find((record) => refKey(record.ref) === refKey(request.sender!));
        senderName = sender?.labels.name ?? "agent";
      }
    } catch (error: unknown) {
      return failure(c, error, "send lookup");
    }
    // The receiving pane sees who typed: Matrix's sender envelope (the matrix.sender fact).
    const text = request.sender
      ? terminalAgentEnvelope({ tabId: request.sender.tabId, name: senderName }, request.text)
      : request.text;
    // The terminal send limit counts the envelope: refuse here, before anything is typed.
    if (text.length > TERMINAL_SEND_TEXT_MAX_CHARS) return c.json({ error: "invalid_request", reason: "text_too_long" }, 413);
    const sent: TerminalRef[] = [];
    try {
      for (const ref of recipients) {
        // A send held for a draft is dropped if the caller disconnects, never typed later.
        await deps.projectAdmission.withWorkspace(admitted.principal.userId, ref.workspaceId, "run", () => (
          deps.verbs.send(ref, { text, signal: c.req.raw.signal })
        ));
        sent.push(ref);
      }
      return c.json({ sent });
    } catch (error: unknown) {
      if (sent.length > 0) {
        // Partial delivery is reported as such, never as success.
        console.warn("[terminal-spawn] send stopped after", sent.length, "of", recipients.length);
        return c.json({ error: "partial", sent }, 207);
      }
      return failure(c, error, "send");
    }
  });

  return app;
}
