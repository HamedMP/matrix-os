import { createHash, randomUUID } from "node:crypto";
import { lstat, mkdir, readdir, readFile, rmdir, unlink, writeFile } from "node:fs/promises";
import { join } from "node:path";
import {
  APPROVAL_AWAIT_MAX_MS, APPROVAL_HOLD_DEFAULT_MS, APPROVAL_HOOK_LEASE_MS, APPROVAL_PANE_PROMPTS_MAX, AwaitApprovalResponseSchema, AgentApprovalSchema,
  approvalSummaryWithLines, type ApprovalDecision,
} from "@matrix-os/contracts/agents-orchestration";

/**
 * The approval half of the agent bridge (spec 2782 APR-1, APR-4): runs inside the
 * harness's blocking `PermissionRequest` hook, raises an approval for its own tab,
 * long-polls for a human decision, marks it applied and returns it. A refusal, or a
 * hold that passes, gives no decision: the harness shows its own prompt in the pane.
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

/** The agent session a hook belongs to: approvals are bound to it, and only its own later hooks clear them. */
export function sessionGenerationOf(payload: Record<string, unknown>): string {
  return text(payload.session_id ?? payload.sessionID ?? "", 64).replace(/[^A-Za-z0-9_.:-]/g, "") || "session";
}

/** Lines in what is being approved (the command, the file content or the replacement text). */
function actionLines(input: Record<string, unknown> | undefined): number {
  const parts: unknown[] = [input?.command, input?.content, input?.new_string,
    ...(Array.isArray(input?.edits) ? input.edits.slice(0, 500).map((edit) => (edit as { new_string?: unknown } | null)?.new_string) : [])];
  return Math.max(1, parts.reduce<number>((total, part) => total + (typeof part === "string" && part ? part.split("\n").length : 0), 0));
}

/** What the card shows and what the decision is bound to (APR-2): a summary and the digest of the exact request. */
export function describePermissionRequest(payload: Record<string, unknown>): { summary: string; digest: string; generation: string } {
  const tool = text(payload.tool_name ?? payload.type ?? "a tool", 40) || "a tool";
  const input = payload.tool_input as Record<string, unknown> | undefined;
  const detail = text(input?.command ?? input?.file_path ?? input?.path ?? input?.url ?? input ?? "", 190);
  // The summary is one line, so the size of a large edit is written into it (push consumers read it back).
  const summary = approvalSummaryWithLines(detail ? `${tool}: ${detail}` : `Use ${tool}`, actionLines(input));
  const digest = createHash("sha256").update(JSON.stringify({ tool: payload.tool_name ?? null, input: payload.tool_input ?? null })).digest("hex");
  return { summary, digest, generation: sessionGenerationOf(payload) };
}

class GatewayStatusError extends Error {
  constructor(readonly status: number) {
    super(`gateway ${status}`);
  }
}
/** The local token file is missing, which is also what a gateway between stop and start looks like. */
class TokenUnavailableError extends Error {
  constructor() {
    super("local gateway token unavailable");
  }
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
    throw new GatewayStatusError(response.status);
  }
  return response.json();
}

/** Before a card exists there is nothing to lose: ride out a restart blip, then let the pane prompt. */
const REGISTER_RETRY_WINDOW_MS = 2_000;
/**
 * A registration that got no answer may still have made the card. The hook then keeps asking
 * with the same request id for as long as that card could take an answer without it: the
 * lease registration grants, plus one request that was still on its way.
 */
const REGISTER_RECONCILE_WINDOW_MS = APPROVAL_HOOK_LEASE_MS + REQUEST_TIMEOUT_MS;
const RETRY_DELAY_MS = 500;
const RETRY_DELAY_MAX_MS = 4_000;

/** No answer, though the request may have arrived (a refused connection never did). */
function mayHaveArrived(error: unknown): boolean {
  if (error instanceof Error && error.name === "TimeoutError") return true;
  return error instanceof TypeError && (error.cause as { code?: unknown } | undefined)?.code !== "ECONNREFUSED";
}

/**
 * Which prompts a pane raised, kept where that pane's later hooks find them (APR-5): one
 * owner-only file per prompt, named by the public request id and holding the agent session.
 * The hook that sees the pane move on names exactly these, and they are removed once named.
 */
const PROMPT_NOTE = /^[0-9a-f]{32}$/;
const PROMPT_NOTE_TTL_MS = 24 * 60 * 60_000;
const promptNotes = (homePath: string, caller: BridgeCaller) =>
  join(homePath, "system", "agent-sessions", "approval-prompts", `${caller.sessionName}.${caller.paneId}`);
const errorCode = (error: unknown) => (error as NodeJS.ErrnoException | null)?.code;
const missing = (error: unknown) => errorCode(error) === "ENOENT";

async function forgetPrompts(homePath: string, caller: BridgeCaller, requests: readonly string[]): Promise<void> {
  const directory = promptNotes(homePath, caller);
  await Promise.all(requests.map((request) => unlink(join(directory, request)).catch((error: unknown) => {
    if (!missing(error)) console.warn("[matrix-agent-bridge] prompt note not removed:", error instanceof Error ? error.name : "unknown_error");
  })));
  // A pane with no notes left keeps no directory either.
  await rmdir(directory).catch((error: unknown) => {
    if (!missing(error) && errorCode(error) !== "ENOTEMPTY") console.warn("[matrix-agent-bridge] prompt notes not removed:", error instanceof Error ? error.name : "unknown_error");
  });
}

async function rememberPrompt(homePath: string, caller: BridgeCaller, request: string, generation: string): Promise<void> {
  if (!PROMPT_NOTE.test(request)) return;
  const directory = promptNotes(homePath, caller);
  for (let attempt = 0; ; attempt += 1) {
    await mkdir(directory, { recursive: true, mode: 0o700 });
    try {
      await writeFile(join(directory, request), generation, { flag: "wx", mode: 0o600 });
      return;
    } catch (error: unknown) {
      // A retried registration wrote it already.
      if (errorCode(error) === "EEXIST") return;
      // Another hook of this pane just removed the emptied directory: make it again, once.
      if (!missing(error) || attempt > 0) throw error;
    }
  }
}

/** This agent session's prompts in this pane, newest first and bounded; stale and surplus notes are removed. */
async function rememberedPrompts(homePath: string, caller: BridgeCaller, generation: string, now: number): Promise<string[]> {
  const directory = promptNotes(homePath, caller);
  const names = await readdir(directory).catch((error: unknown) => {
    if (missing(error)) return [] as string[];
    throw error;
  });
  const notes: Array<{ request: string; at: number; mine: boolean }> = [];
  for (const request of names.filter((name) => PROMPT_NOTE.test(name)).slice(0, 1_024)) {
    try {
      const info = await lstat(join(directory, request));
      // Only our own small regular files; anything else is left alone.
      if (!info.isFile() || info.size > 64) continue;
      notes.push({ request, at: info.mtimeMs, mine: (await readFile(join(directory, request), "utf8")) === generation });
    } catch (error: unknown) {
      if (!missing(error)) throw error;
    }
  }
  notes.sort((a, b) => b.at - a.at);
  const kept = notes.filter((note, index) => index < APPROVAL_PANE_PROMPTS_MAX && now - note.at < PROMPT_NOTE_TTL_MS);
  await forgetPrompts(homePath, caller, notes.filter((note) => !kept.includes(note)).map((note) => note.request));
  return kept.filter((note) => note.mine).map((note) => note.request);
}

/**
 * A failure that a restarting gateway produces. No answer at all (refused, reset, timed out)
 * and 401 (the restart wrote a new local token) always are. 5xx and 429 are only once the
 * card exists: before that, 503 is how the gateway says agents are off, and the pane must
 * prompt at once.
 */
function isTransient(error: unknown, registered: boolean): boolean {
  if (error instanceof GatewayStatusError) return error.status === 401 || (registered && (error.status >= 500 || error.status === 429));
  // fetch rejects with TypeError when nothing answers and with TimeoutError when the request times out.
  return error instanceof TokenUnavailableError || error instanceof TypeError || (error instanceof Error && error.name === "TimeoutError");
}

/**
 * Raise, wait, apply. Returns the decision to hand the harness, or null to let the pane prompt.
 *
 * A gateway restart during the hold does not end the hook: every call is retried until the
 * original deadline with the same request id and a freshly read local token. Registration is
 * idempotent on that id, the decision is CAS'd, and applied is idempotent, so a retry never
 * doubles anything.
 *
 * The card never outlives the hook by more than a few seconds. The server takes an answer only
 * while this hook's lease runs: registration grants it and every poll renews it. A hook that
 * gives up (refused, unreachable, killed) stops polling, the lease lapses, and the card says
 * "Answer in the pane". A registration whose reply was lost is asked again with the same id
 * for as long as that lease could run, so the hook either follows its card or outlasts it.
 */
export async function requestApproval(options: {
  /** The gateway and local token; a function is asked again before every call, because a restart replaces the token. */
  connection: BridgeConnection | (() => Promise<BridgeConnection | null>);
  caller: BridgeCaller;
  harness: "claude" | "codex" | "opencode";
  payload: Record<string, unknown>;
  holdMs?: number;
  now?: () => number;
  retryDelayMs?: number;
  /** The owner's home: where the prompt is noted for this pane's later hooks. Without it nothing is noted. */
  homePath?: string;
}): Promise<ApprovalDecision | null> {
  const now = options.now ?? Date.now;
  const holdMs = options.holdMs ?? APPROVAL_HOLD_DEFAULT_MS;
  const { summary, digest, generation } = describePermissionRequest(options.payload);
  // One identity for the whole hook: the idempotency key of the registration and this hook's proof afterwards.
  const requestId = randomUUID();
  let registered = false;
  let reconciling = false;
  let deadline = now() + REGISTER_RETRY_WINDOW_MS;

  async function attempt(path: string, init: { method: "GET" | "POST"; body?: unknown; timeoutMs?: number }): Promise<unknown> {
    let delay = options.retryDelayMs ?? RETRY_DELAY_MS;
    for (;;) {
      try {
        const connection = typeof options.connection === "function" ? await options.connection() : options.connection;
        if (!connection) throw new TokenUnavailableError();
        return await call(connection, path, init);
      } catch (error: unknown) {
        if (!registered && !reconciling && mayHaveArrived(error)) {
          // The card may exist: do not leave it to the pane while it could still be answered.
          reconciling = true;
          deadline = now() + REGISTER_RECONCILE_WINDOW_MS;
        }
        if (!isTransient(error, registered) || now() + delay >= deadline) throw error;
        await new Promise((resolve) => setTimeout(resolve, delay));
        delay = Math.min(delay * 2, RETRY_DELAY_MAX_MS);
      }
    }
  }

  const approval = AgentApprovalSchema.parse((await attempt("/api/agents/approvals", {
    method: "POST",
    body: { caller: options.caller, harness: options.harness, requestId, sessionGeneration: generation, actionSummary: summary, actionDigest: digest, holdMs },
  }) as { approval: unknown }).approval);
  registered = true;
  const { homePath } = options;
  if (homePath) {
    await rememberPrompt(homePath, options.caller, approval.requestId, generation).catch((error: unknown) => {
      // Without the note this pane's later hooks cannot clear the card; the hold and the lease still end it.
      console.warn("[matrix-agent-bridge] prompt note not written:", error instanceof Error ? error.name : "unknown_error");
    });
  }
  // The server owns the hold: poll until it answers expired, with a small grace so the last poll sees it.
  deadline = Date.parse(approval.holdUntil) + 2_000;
  const query = new URLSearchParams({ sessionName: options.caller.sessionName, paneId: options.caller.paneId, requestId });
  try {
    while (now() < deadline) {
      const timeoutMs = Math.max(1_000, Math.min(APPROVAL_AWAIT_MAX_MS, deadline - now()));
      query.set("timeoutMs", String(timeoutMs));
      const state = AwaitApprovalResponseSchema.parse(await attempt(`/api/agents/approvals/${approval.id}/await?${query}`, {
        method: "GET", timeoutMs: timeoutMs + REQUEST_TIMEOUT_MS,
      }));
      if (state.state === "decided" && state.decision) {
        // Applied is CAS'd on the revision we saw: this hook is the only consumer, so it applies once.
        // A 409 means the decision was revoked first: keep waiting for the next answer.
        const applied = await attempt(`/api/agents/approvals/${approval.id}/applied`, { method: "POST", body: { caller: options.caller, requestId, revision: state.revision } })
          .then(() => true, (error: unknown) => {
            if (error instanceof GatewayStatusError && error.status === 409) return false;
            throw error;
          });
        if (applied) {
          // Answered on a card: the pane has no prompt left to clear.
          if (homePath) await forgetPrompts(homePath, options.caller, [approval.requestId]);
          return state.decision;
        }
        continue;
      }
      if (state.state !== "pending" || state.holdExpired) return null;
    }
  } catch (error: unknown) {
    // The card exists but this hook can no longer follow it (refused, or unreachable to the end
    // of the hold): the pane prompts, and with no more polls the card stops taking answers.
    console.warn("[matrix-agent-bridge] approval wait ended:", error instanceof GatewayStatusError ? error.message : error instanceof Error ? error.name : "unknown_error");
  }
  return null;
}

/**
 * The pane moved past its prompt (APR-5): the prompts this pane noted for this agent session
 * are answered. A pane that noted none has nothing to say, so it clears nothing.
 */
export async function notifyPaneResolved(options: {
  connection: BridgeConnection; caller: BridgeCaller; payload: Record<string, unknown>; homePath: string; now?: () => number;
}): Promise<void> {
  const generation = sessionGenerationOf(options.payload);
  const requests = await rememberedPrompts(options.homePath, options.caller, generation, (options.now ?? Date.now)());
  if (requests.length === 0) return;
  await call(options.connection, "/api/agents/approvals/pane-resolved", {
    method: "POST", body: { caller: options.caller, sessionGeneration: generation, requests }, timeoutMs: 2_000,
  });
  await forgetPrompts(options.homePath, options.caller, requests);
}

const SESSION_PERMISSION_UPDATES = new Set(["addRules", "addDirectories"]);
const MAX_PERMISSION_UPDATES = 20;

/**
 * "Approve for this chat" must end with the chat. The harness's suggestions can name saved
 * settings (`userSettings`, `projectSettings`, `localSettings`) or switch the permission
 * mode: only rule and directory additions are passed on, never a deny rule, and always with
 * `destination: "session"`.
 */
function sessionPermissionUpdates(suggestions: unknown): Array<Record<string, unknown>> {
  if (!Array.isArray(suggestions)) return [];
  const updates: Array<Record<string, unknown>> = [];
  for (const suggestion of suggestions.slice(0, MAX_PERMISSION_UPDATES)) {
    if (typeof suggestion !== "object" || suggestion === null || Array.isArray(suggestion)) continue;
    const update = suggestion as Record<string, unknown>;
    if (typeof update.type !== "string" || !SESSION_PERMISSION_UPDATES.has(update.type)) continue;
    if (update.type === "addRules" && update.behavior !== "allow") continue;
    updates.push({ ...update, destination: "session" });
  }
  return updates;
}

/** Claude Code's `PermissionRequest` hook output for a decision. */
export function claudePermissionOutput(decision: ApprovalDecision, payload: Record<string, unknown>): string {
  const behavior = decision === "deny" ? "deny" : "allow";
  const updates = decision === "allow_session" ? sessionPermissionUpdates(payload.permission_suggestions) : [];
  return JSON.stringify({
    hookSpecificOutput: {
      hookEventName: "PermissionRequest",
      decision: {
        behavior,
        ...(behavior === "deny" ? { message: "Denied in Matrix" } : {}),
        ...(updates.length > 0 ? { updatedPermissions: updates } : {}),
      },
    },
  });
}
