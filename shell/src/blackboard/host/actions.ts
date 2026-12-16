/**
 * Block events run the view's own actions (spec 2797 → Actions). When a block
 * emits an event its node has an action for, the host sends
 * `POST /api/blackboard/views/:id/actions` naming the node and the event; the
 * gateway runs the action stored on the saved view, never one from the
 * browser. A risky scope comes back `approval_required` (202) and the trust
 * prompt opens over `/ws/blackboard`; approving there runs the action.
 *
 * Host ops (`view.open`, `view.back`, `state.set`, `toast`) never leave the
 * browser: they run in the shell (`host-ops.ts`, `useHostOps.ts`) and are
 * never sent. A draft from a running turn is not saved, so its events run
 * nothing.
 */
import { useState } from "react";
import { HOST_ACTION_OPS, type BlackboardView, type ViewNode } from "@matrix-os/contracts/blackboard";
import { gatewayHref } from "./gateway-href";
import { hostOpFor, type HostOp } from "./host-ops";

const TIMEOUT_MS = 10_000;
const MAX_BODY_BYTES = 8 * 1024;
const EVENT_NAME = /^[A-Za-z][A-Za-z0-9_]{0,39}$/;

export type ActionOutcome = "done" | "approval" | "refused" | "failed";

export interface ActionBody {
  nodeId: string;
  event: string;
  row?: Record<string, unknown>;
  /** The view's state as the owner sees it, so `{{ state.x }}` reads a `state.set` that is not saved yet. */
  state?: Record<string, unknown>;
  params?: Record<string, unknown>;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === "object" && !Array.isArray(value);
}

function findNode(root: ViewNode, id: string): ViewNode | null {
  const stack: ViewNode[] = [root];
  while (stack.length > 0) {
    const node = stack.pop()!;
    if (node.id === id) return node;
    stack.push(...(node.children ?? []));
  }
  return null;
}

/** The node's action for an event when the gateway would run it; null for none and for host ops. */
export function gatewayAction(view: BlackboardView, nodeId: string, event: string) {
  const action = findNode(view.root, nodeId)?.actions?.[event];
  if (!action || (HOST_ACTION_OPS as readonly string[]).includes(action.op)) return null;
  return action;
}

/**
 * The request body for an event: its `row` fills `{{ row.x }}`, the rest fills
 * `{{ params.x }}`, and the view's current state fills `{{ state.x }}`. Null
 * when it cannot be sent.
 */
export function actionBody(nodeId: string, event: string, payload: unknown, state?: Record<string, unknown>): ActionBody | null {
  if (!EVENT_NAME.test(event)) return null;
  const { row, ...params } = isRecord(payload) ? payload : {};
  const current = isRecord(state) ? state : {};
  const body: ActionBody = {
    nodeId, event,
    ...(isRecord(row) ? { row } : {}),
    ...(Object.keys(current).length > 0 ? { state: current } : {}),
    ...(Object.keys(params).length > 0 ? { params } : {}),
  };
  return new TextEncoder().encode(JSON.stringify(body)).length <= MAX_BODY_BYTES ? body : null;
}

export async function runViewAction(gatewayUrl: string, viewId: string, body: ActionBody): Promise<ActionOutcome> {
  try {
    const response = await fetch(gatewayHref(gatewayUrl, `/api/blackboard/views/${encodeURIComponent(viewId)}/actions`), {
      method: "POST",
      cache: "no-store",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(TIMEOUT_MS),
    });
    if (response.status === 202) return "approval";
    if (!response.ok) {
      console.warn("[blackboard] action refused:", response.status);
      return "failed";
    }
    const reply = (await response.json()) as { ok?: unknown };
    return reply.ok === true ? "done" : "refused";
  } catch (error) {
    console.warn("[blackboard] action failed:", error instanceof Error ? error.name : "UnknownError");
    return "failed";
  }
}

/**
 * Runs block events of the saved view: host ops in the shell through `host`,
 * App OS actions through the gateway. `failed` is true after an action that
 * did not reach the gateway or was refused by it, until the next one.
 */
export function useViewActions(
  gatewayUrl: string,
  saved: BlackboardView | null,
  host: { run(op: HostOp, view: BlackboardView): void },
): { act(nodeId: string, event: string, payload: unknown): void; failed: boolean } {
  const [failed, setFailed] = useState(false);
  const act = (nodeId: string, event: string, payload: unknown) => {
    if (!saved) return;
    const hostOp = hostOpFor(saved, nodeId, event, payload);
    if (hostOp !== undefined) {
      if (hostOp) host.run(hostOp, saved);
      else console.warn("[blackboard] host op refused:", event);
      return;
    }
    if (!gatewayAction(saved, nodeId, event)) return;
    const body = actionBody(nodeId, event, payload, saved.state);
    if (!body) return;
    setFailed(false);
    void runViewAction(gatewayUrl, saved.id, body).then((outcome) => setFailed(outcome === "failed"));
  };
  return { act, failed };
}
