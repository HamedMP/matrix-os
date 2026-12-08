// Spawn primitives for other workstreams (spec 2772 X1–X3; WS-4 builds 80.1–80.7
// and the 39.5 verbs on them). Owner-only, studio_v2_terminals gated:
//   POST /api/terminal/spawn  start a labelled child with a lifetime and a placement
//   POST /api/terminal/wait   wait on children or targets, refused if it closes a cycle
//   POST /api/terminal/send   send to one terminal or up to 16 by label, tagged with the sender
import { Hono, type Context } from "hono";
import { bodyLimit } from "hono/body-limit";
import type { TerminalRef } from "@matrix-os/contracts";
import {
  TERMINAL_SPAWN_MAX_LABELS,
  TerminalSendRequestSchema,
  TerminalSpawnRequestSchema,
  TerminalWaitRequestSchema,
} from "@matrix-os/contracts/terminal-engine";
import { isRequestPrincipalError, mapRequestPrincipalError, type RequestPrincipal } from "../request-principal.js";
import { createRateLimiter, type RateLimiter } from "../security/rate-limiter.js";
import { terminalRuntimeOwnerAccess } from "../shell/workspace-routes.js";
import { terminalAgentEnvelope, type TerminalRunInput, type TerminalRunResult, type TerminalChildrenWaitResult } from "../terminal-agent/agents.js";
import { TerminalLabelKeySchema } from "../terminal-agent/registry.js";
import type { TerminalAgentRecord } from "../terminal-agent/registry.js";
import { TerminalAgentVerbError } from "../terminal-agent/verbs.js";
import type { TerminalWaitResult } from "../terminal-agent/wait.js";
import { studioV2TerminalsEnabled } from "./studio-v2-flag.js";
import { WaitCapacityError, WaitCycleError, WaitGraph } from "./wait-graph.js";

const SPAWN_BODY_LIMIT = 16 * 1024;
const WAIT_BODY_LIMIT = 1024;
const SEND_BODY_LIMIT = 72 * 1024;
const MAX_SEND_TARGETS = 16;

export interface TerminalSpawnDeps {
  agents: {
    run(input: TerminalRunInput): Promise<TerminalRunResult>;
    waitChildren(parent: TerminalRef, input: { mode: "any" | "all"; timeoutMs: number; signal?: AbortSignal }): Promise<TerminalChildrenWaitResult>;
  };
  verbs: { send(ref: TerminalRef, input: { text: string; signal?: AbortSignal }): Promise<{ sent: true; heldMs: number }> };
  waiter: { wait(ref: TerminalRef, input: { timeoutMs?: number; signal?: AbortSignal }): Promise<TerminalWaitResult> };
  /** Read-only view of the agent registry: labels and parents. */
  registry: { list(): Promise<TerminalAgentRecord[]>; children(parent: TerminalRef): Promise<TerminalAgentRecord[]> };
  getPrincipal(context: Context): RequestPrincipal;
  terminalOwnerIds: readonly string[];
  enabled?: () => boolean;
  rateLimiter?: RateLimiter;
  graph?: WaitGraph;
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
  const limit = (maxSize: number) => bodyLimit({ maxSize, onError: (c) => c.json({ error: "invalid_request" }, 413) });

  async function admit(c: Context, schema: { safeParse(value: unknown): { success: true; data: unknown } | { success: false } }) {
    if (!enabled()) return { response: c.json({ error: "unavailable" }, 503) };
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
    return { data: parsed.data };
  }

  function failure(c: Context, error: unknown, label: string) {
    if (error instanceof TerminalAgentVerbError) return c.json({ error: error.code }, verbStatus(error));
    console.error(`[terminal-spawn] ${label} failed:`, error instanceof Error ? error.name : "UnknownError");
    return c.json({ error: "runtime_unavailable" }, 503);
  }

  app.post("/spawn", limit(SPAWN_BODY_LIMIT), async (c) => {
    const admitted = await admit(c, TerminalSpawnRequestSchema);
    if ("response" in admitted) return admitted.response;
    const request = TerminalSpawnRequestSchema.parse(admitted.data);
    const userLabels = Object.entries(request.labels);
    if (userLabels.some(([key]) => !TerminalLabelKeySchema.safeParse(key).success || key.startsWith("matrix."))) {
      return c.json({ error: "invalid_request" }, 400);
    }
    // Matrix's own facts ride as reserved labels so every client renders the split or tab (X1).
    const labels: Record<string, string> = {
      ...request.labels,
      "matrix.lifetime": request.lifetime,
      "matrix.focus": request.focus ? "true" : "false",
      ...(request.placement ? { "matrix.placement": request.placement } : {}),
    };
    try {
      const result = await deps.agents.run({
        name: request.name,
        cwd: request.cwd,
        ...(request.argv ? { argv: request.argv } : {}),
        ...(request.template ? { template: request.template } : {}),
        ...(request.task ? { task: request.task } : {}),
        ...(request.projectId ? { projectId: request.projectId } : {}),
        ...(request.parent ? { parent: request.parent } : { noParent: true }),
        outliveParent: request.lifetime === "outlives-parent",
        labels,
      });
      return c.json({ ref: result.ref, tab: result.tab, ...(result.parent ? { parent: result.parent } : {}), labels }, 201);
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
    try {
      targets = request.targets
        ? request.targets.map(refKey)
        : (await deps.registry.children(request.waiter)).map((record) => refKey(record.ref));
    } catch (error: unknown) {
      return failure(c, error, "wait lookup");
    }
    let open: { release(): void };
    try {
      open = graph.begin(waiter, targets);
    } catch (error: unknown) {
      if (error instanceof WaitCycleError) return c.json({ error: "wait_cycle", cycle: error.cycle.map(fromKey) }, 409);
      if (error instanceof WaitCapacityError) return c.json({ error: "rate_limited" }, 429, { "Retry-After": "10" });
      throw error;
    }
    const controller = new AbortController();
    c.req.raw.signal?.addEventListener("abort", () => controller.abort(), { once: true });
    try {
      if (!request.targets) {
        const result = await deps.agents.waitChildren(request.waiter, { mode: "any", timeoutMs: request.timeoutMs, signal: controller.signal });
        return c.json({ kind: "children", result });
      }
      // The first target to stop working ends the wait; the others are released.
      const result = await Promise.race(request.targets.map(async (target) => ({
        target,
        result: await deps.waiter.wait(target, { timeoutMs: request.timeoutMs, signal: controller.signal }),
      })));
      return c.json({ kind: "target", ...result });
    } catch (error: unknown) {
      return failure(c, error, "wait");
    } finally {
      controller.abort();
      open.release();
    }
  });

  app.post("/send", limit(SEND_BODY_LIMIT), async (c) => {
    const admitted = await admit(c, TerminalSendRequestSchema);
    if ("response" in admitted) return admitted.response;
    const request = TerminalSendRequestSchema.parse(admitted.data);
    let recipients: TerminalRef[];
    let senderName = "agent";
    try {
      const records = await deps.registry.list();
      if ("ref" in request.to) {
        recipients = [request.to.ref];
      } else {
        const wanted = Object.entries(request.to.labels);
        if (wanted.length === 0 || wanted.length > TERMINAL_SPAWN_MAX_LABELS) return c.json({ error: "invalid_request" }, 400);
        recipients = records
          .filter((record) => wanted.every(([key, value]) => record.labels[key] === value))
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
    const sent: TerminalRef[] = [];
    try {
      for (const ref of recipients) {
        await deps.verbs.send(ref, { text });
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
