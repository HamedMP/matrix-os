import { createHash, randomUUID } from "node:crypto";
import { lstat, readFile } from "node:fs/promises";
import { join } from "node:path";
import {
  APPROVAL_AWAIT_MAX_MS, APPROVAL_HOLD_DEFAULT_MS, AwaitApprovalResponseSchema, AgentApprovalSchema,
  type ApprovalDecision,
} from "@matrix-os/contracts/agents-orchestration";

/**
 * The approval half of the agent bridge (spec 2782 APR-1, APR-4): runs inside the
 * harness's blocking `PermissionRequest` hook, raises an approval for its own tab,
 * long-polls for a human decision, marks it applied and returns it. Any failure, or
 * a hold that passes, returns null: the harness shows its own prompt in the pane.
 */
export const APPROVAL_HOOK_TIMEOUT_SECONDS = Math.ceil(APPROVAL_HOLD_DEFAULT_MS / 1000) + 15;
const REQUEST_TIMEOUT_MS = 5_000;
const TOKEN = /^[a-f0-9]{64}$/;
const PORT = /^[1-9][0-9]{0,4}$/;

export interface BridgeConnection { gatewayUrl: string; token: string }
export interface BridgeCaller { sessionName: string; paneId: string }

/** This machine's gateway and the owner-only local token (the same rule as `matrix shell` inside a pane). */
export async function localBridgeConnection(env: NodeJS.ProcessEnv): Promise<BridgeConnection | null> {
  const home = env.MATRIX_HOME || env.HOME;
  if (!home) return null;
  const path = join(home, ".cache", "matrix", "terminal-agent.token");
  try {
    const info = await lstat(path);
    if (!info.isFile() || info.isSymbolicLink() || (info.mode & 0o077) !== 0 || info.size > 128) return null;
    const token = (await readFile(path, "utf8")).trim();
    if (!TOKEN.test(token)) return null;
    const port = PORT.test(env.PORT ?? "") && Number(env.PORT) <= 65_535 ? env.PORT : "4000";
    return { gatewayUrl: `http://127.0.0.1:${port}`, token };
  } catch (error: unknown) {
    const code = error instanceof Error ? (error as NodeJS.ErrnoException).code : undefined;
    if (code !== "ENOENT") console.warn("[matrix-agent-bridge] local token unreadable:", code ?? "unknown_error");
    return null;
  }
}

function text(value: unknown, max: number): string {
  const raw = typeof value === "string" ? value : JSON.stringify(value ?? "");
  return raw.replace(/[\u0000-\u001f\u007f]+/g, " ").trim().slice(0, max);
}

/** What the card shows and what the decision is bound to (APR-2): a summary and the digest of the exact request. */
export function describePermissionRequest(payload: Record<string, unknown>): { summary: string; digest: string; generation: string } {
  const tool = text(payload.tool_name ?? payload.type ?? "a tool", 40) || "a tool";
  const input = payload.tool_input as Record<string, unknown> | undefined;
  const detail = text(input?.command ?? input?.file_path ?? input?.path ?? input?.url ?? input ?? "", 190);
  const summary = (detail ? `${tool}: ${detail}` : `Use ${tool}`).slice(0, 240);
  const digest = createHash("sha256").update(JSON.stringify({ tool: payload.tool_name ?? null, input: payload.tool_input ?? null })).digest("hex");
  const session = text(payload.session_id ?? payload.sessionID ?? "", 64).replace(/[^A-Za-z0-9_.:-]/g, "") || "session";
  return { summary, digest, generation: session };
}

async function call(connection: BridgeConnection, path: string, init: { method: "GET" | "POST"; body?: unknown; timeoutMs?: number }): Promise<unknown> {
  const response = await fetch(`${connection.gatewayUrl}${path}`, {
    method: init.method,
    headers: { authorization: `Bearer ${connection.token}`, accept: "application/json", ...(init.body ? { "content-type": "application/json" } : {}) },
    ...(init.body ? { body: JSON.stringify(init.body) } : {}),
    signal: AbortSignal.timeout(init.timeoutMs ?? REQUEST_TIMEOUT_MS),
    redirect: "error",
  });
  if (!response.ok) {
    await response.body?.cancel();
    throw new Error(`gateway ${response.status}`);
  }
  return response.json();
}

/** Raise, wait, apply. Returns the decision to hand the harness, or null to let the pane prompt. */
export async function requestApproval(options: {
  connection: BridgeConnection;
  caller: BridgeCaller;
  harness: "claude" | "codex" | "opencode";
  payload: Record<string, unknown>;
  holdMs?: number;
  now?: () => number;
}): Promise<ApprovalDecision | null> {
  const now = options.now ?? Date.now;
  const holdMs = options.holdMs ?? APPROVAL_HOLD_DEFAULT_MS;
  const { summary, digest, generation } = describePermissionRequest(options.payload);
  const registered = AgentApprovalSchema.parse((await call(options.connection, "/api/agents/approvals", {
    method: "POST",
    body: { caller: options.caller, harness: options.harness, requestId: randomUUID(), sessionGeneration: generation, actionSummary: summary, actionDigest: digest, holdMs },
  }) as { approval: unknown }).approval);
  const query = new URLSearchParams({ sessionName: options.caller.sessionName, paneId: options.caller.paneId });
  // The server owns the hold: poll until it answers expired, with a small grace so the last poll sees it.
  const deadline = Date.parse(registered.holdUntil) + 2_000;
  while (now() < deadline) {
    const timeoutMs = Math.max(1_000, Math.min(APPROVAL_AWAIT_MAX_MS, deadline - now()));
    query.set("timeoutMs", String(timeoutMs));
    const state = AwaitApprovalResponseSchema.parse(await call(options.connection, `/api/agents/approvals/${registered.id}/await?${query}`, {
      method: "GET", timeoutMs: timeoutMs + REQUEST_TIMEOUT_MS,
    }));
    if (state.state === "decided" && state.decision) {
      // Applied is CAS'd on the revision we saw: this hook is the only consumer, so it applies once.
      // A 409 means the decision was revoked first: keep waiting for the next answer.
      const applied = await call(options.connection, `/api/agents/approvals/${registered.id}/applied`, { method: "POST", body: { caller: options.caller, revision: state.revision } })
        .then(() => true, (error: unknown) => {
          if (error instanceof Error && error.message === "gateway 409") return false;
          throw error;
        });
      if (applied) return state.decision;
      continue;
    }
    if (state.state !== "pending" || state.holdExpired) return null;
  }
  return null;
}

/** Claude Code's `PermissionRequest` hook output for a decision. */
export function claudePermissionOutput(decision: ApprovalDecision, payload: Record<string, unknown>): string {
  const behavior = decision === "deny" ? "deny" : "allow";
  const suggestions = decision === "allow_session" && Array.isArray(payload.permission_suggestions) ? payload.permission_suggestions : undefined;
  return JSON.stringify({
    hookSpecificOutput: {
      hookEventName: "PermissionRequest",
      decision: {
        behavior,
        ...(behavior === "deny" ? { message: "Denied in Matrix" } : {}),
        ...(suggestions ? { updatedPermissions: suggestions } : {}),
      },
    },
  });
}
