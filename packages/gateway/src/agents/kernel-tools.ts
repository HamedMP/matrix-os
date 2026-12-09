import { randomUUID } from "node:crypto";
import type { AgentOrchestrationKernelTools } from "@matrix-os/kernel";
import { SpawnRequestSchema, type AgentNode } from "@matrix-os/contracts/agents-orchestration";
import { AgentsError } from "./errors.js";
import type { AgentOrchestrationServices } from "./services.js";

const WAIT_POLL_MS = 1_000;
const MAX_WAIT_MS = 90_000;
/** A node is done waiting for when it ended or needs someone. */
const settled = (node: AgentNode) => node.state === "finished" || node.state === "removed" || node.state === "failed"
  || node.agentStatus === "blocked" || node.agentStatus === "error" || node.agentStatus === "done";
const summary = (node: AgentNode) => ({
  id: node.id, name: node.name, state: node.state, agentStatus: node.agentStatus, statusMessage: node.statusMessage, exitCode: node.exitCode,
});

/**
 * Spec 2782 CLI-2: the kernel's agents_* tools over the same services as the routes.
 * The kernel acts for the owner (createdBy "user", no parent pane); services come from
 * `services()` at call time because WS-4 starts after the dispatcher, and a call before
 * that (or with the flag off) fails with `unavailable` rather than doing anything else.
 */
export function createAgentOrchestrationKernelTools(
  services: () => AgentOrchestrationServices | null | Promise<AgentOrchestrationServices | null>,
  options: { sleep?: (ms: number) => Promise<void>; now?: () => number } = {},
): AgentOrchestrationKernelTools {
  const sleep = options.sleep ?? ((ms: number) => new Promise<void>((resolve) => { setTimeout(resolve, ms).unref?.(); }));
  const now = options.now ?? Date.now;
  async function ready(): Promise<AgentOrchestrationServices> {
    const value = await services();
    if (!value) throw new AgentsError("unavailable");
    return value;
  }
  return {
    async spawn(input) {
      const s = await ready();
      const request = SpawnRequestSchema.safeParse({ ...input, clientRequestId: input.clientRequestId ?? randomUUID().replaceAll("-", "") });
      if (!request.success) throw new AgentsError("invalid_request");
      return s.spawn.spawn(s.ownerId, request.data, { kind: "user" });
    },
    async children(input) {
      const s = await ready();
      return input.nodeId ? s.spawn.children(s.ownerId, input.nodeId, input.tree) : s.nodes.list(s.ownerId);
    },
    async wait(input) {
      const s = await ready();
      const deadline = now() + Math.min(Math.max(0, input.timeoutMs), MAX_WAIT_MS);
      for (;;) {
        const nodes = await Promise.all(input.nodeIds.map((id) => s.spawn.get(s.ownerId, id)));
        if (nodes.every(settled)) return { timedOut: false, nodes: nodes.map(summary) };
        if (now() >= deadline) return { timedOut: true, nodes: nodes.map(summary) };
        await sleep(Math.min(WAIT_POLL_MS, Math.max(1, deadline - now())));
      }
    },
    async ask(input) {
      const s = await ready();
      const gate = input.decisionId
        ? await s.decisions.get(s.ownerId, input.decisionId)
        : await s.decisions.ask(s.ownerId, {
          question: input.question!, options: input.options!, clientRequestId: randomUUID().replaceAll("-", ""),
          ...(input.timeoutMinutes ? { timeoutMinutes: input.timeoutMinutes } : {}),
        }, { kind: "owner" });
      // await is capped at 60 s per call; loop to honour up to 90 s.
      const deadline = now() + Math.min(input.waitMs, MAX_WAIT_MS);
      let current = gate;
      while (current.state === "open" && now() < deadline) current = await s.decisions.await(s.ownerId, gate.id, deadline - now());
      return { decisionId: current.id, state: current.state, choice: current.choice, option: current.choice === null ? null : current.options[current.choice] ?? null };
    },
    async notes(input) {
      const s = await ready();
      if (input.append) return s.nodes.appendNote(s.ownerId, input.nodeId, "Matrix", input.append);
      return s.nodes.notes(s.ownerId, input.nodeId);
    },
  };
}
