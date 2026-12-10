import { mkdir, mkdtemp, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Hono } from "hono";
import type { KyselyPGlite } from "kysely-pglite";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { TerminalWorkspaceSchema, type CanonicalChatExecutionRootRef, type CanonicalChatMessage, type CanonicalChatRun, type CanonicalChatTurn } from "@matrix-os/contracts";
import { authMiddleware } from "../../packages/gateway/src/auth";
import { ChatRepository } from "../../packages/gateway/src/chat/repository";
import { createChatExecutionRootResolver, type ChatExecutionRootResolver } from "../../packages/gateway/src/chat/execution-root";
import { registerResumeFactsOperation, type TerminalNativeSessionFactsReader } from "../../packages/gateway/src/chat/resume-facts";
import { ChatResumeFactsRepository } from "../../packages/gateway/src/chat/resume-facts-repository";
import { unbindPublicApi } from "../../packages/gateway/src/public-api/define-route";
import { clearOperationHandlers, createOperationHandlerLookup } from "../../packages/gateway/src/public-api/operation-handlers";
import { registerPublicApi } from "../../packages/gateway/src/public-api/register";
import { issueApiAccessJwt } from "../../packages/platform/src/api-tokens/exchange";
import { createTestPGlite } from "../helpers/pglite-test-helper.js";

const SECRET = "s".repeat(40);
const OWNER = "user_resume_owner";
const owner = { type: "personal" as const, ownerId: OWNER };
const otherOwner = { type: "personal" as const, ownerId: "user_someone_else" };
const saved = { ...process.env };
const now = "2026-12-01T00:00:00.000Z";
const CLAUDE_SESSION = "3f2b8c1e-5d4a-4f6b-9c2d-7e8f9a0b1c2d";
const CODEX_THREAD = "0199a213-81c0-7800-8aa1-bbab2a035a53";
const WORKSPACE = `tws_${"a".repeat(32)}`;
const TAB = `tt_${"b".repeat(32)}`;
const INCARNATION = `ti_${"c".repeat(32)}`;
let pglite: InstanceType<typeof KyselyPGlite>;
let repository: ChatRepository;
let home: string;
let executionRoots: ChatExecutionRootResolver;

async function token(scopes: string[]) {
  const issued = await issueApiAccessJwt({ secret: SECRET, owner: OWNER, token: {
    id: "tok_resumeresumeresume00", name: "CLI", bundle: "custom", scopes, computers: null, audience: "user", last4: "abcd",
    createdAt: new Date().toISOString(), expiresAt: new Date(Date.now() + 86_400_000).toISOString(), lastUsedAt: null, revokedAt: null,
  } });
  return issued!.accessToken;
}

const SIBLING_TAB = `tt_${"f".repeat(32)}`;
const SIBLING_INCARNATION = `ti_${"9".repeat(32)}`;
const tab = (id: string, incarnation: string, order: number) => ({ id, workspaceId: WORKSPACE, name: "claude", cwd: "projects/demo", status: "running",
  revision: 1, order, accessScope: "owner", agent: { providerId: "claude" }, createdAt: now, updatedAt: now, incarnation });
const terminal = {
  async listWorkspaces() {
    // Two Claude panes in the same folder: the sibling's facts must never answer for this tab.
    return [TerminalWorkspaceSchema.parse({
      id: WORKSPACE, scope: "main", canonicalSize: { cols: 80, rows: 24 }, status: "running", revision: 1, createdAt: now, updatedAt: now,
      tabs: [tab(TAB, INCARNATION, 0), tab(SIBLING_TAB, SIBLING_INCARNATION, 1)],
    })];
  },
};
const COMPUTER = "alice";
type NativeKey = Parameters<TerminalNativeSessionFactsReader>[0];
let readerCalls: NativeKey[] = [];
let readTerminalNativeSession: TerminalNativeSessionFactsReader | undefined;

function gateway() {
  unbindPublicApi();
  const app = new Hono();
  app.use("*", authMiddleware("owner-runtime-token"));
  registerPublicApi(app, {
    env: { NODE_ENV: "production", MATRIX_FLAGS: "studio_v2,studio_v2_api,studio_v2_agents", MATRIX_CLERK_USER_ID: OWNER, MATRIX_RUNTIME_SLOT: "build", UPGRADE_TOKEN: "machine-token" },
    version: "1.0.0", terminal: null, terminalOwnerIds: [OWNER], ownerDb: () => repository.kysely as never,
  });
  // As in collaboration-chat-routes.ts: registered after the public API binds.
  registerResumeFactsOperation({ homePath: home, ownerIds: [OWNER], terminal, executionRoots, chats: new ChatResumeFactsRepository(repository.kysely),
    ...(readTerminalNativeSession ? { computerId: COMPUTER, readTerminalNativeSession } : {}) });
  return app;
}

async function call(body: unknown, scopes: string[] = ["agents.read"]) {
  const response = await gateway().request("/api/v1/agents.sessions.resumeCommand", {
    method: "POST",
    headers: { authorization: `Bearer ${await token(scopes)}`, "content-type": "application/json" },
    body: JSON.stringify(body),
  });
  return { status: response.status, body: await response.json() as any };
}

/** One accepted run in its own Chat, with the adapter state the harness reported for it. */
async function run(input: {
  chatId: string; driverKind: string; state?: unknown; who?: typeof owner;
  executionRoot?: CanonicalChatExecutionRootRef; executionRootFingerprint?: string;
}) {
  const who = input.who ?? owner;
  const suffix = input.chatId.slice(5);
  await repository.create(who, { id: input.chatId, clientRequestId: `req_${suffix}`, title: "Resume me" });
  const message: CanonicalChatMessage = {
    id: `msg_${suffix}_1`, chatId: input.chatId, seq: 1, role: "user", state: "committed", purpose: "ai_request",
    turnId: `cturn_${suffix}_1`, parts: [{ type: "text", text: "go" }], createdAt: now,
  };
  const turn: CanonicalChatTurn = {
    id: message.turnId!, chatId: input.chatId, clientRequestId: `req_${suffix}_turn`, baseMessageSeq: 0,
    inputMessageId: message.id, status: "accepted", createdAt: now, updatedAt: now,
  };
  const instanceId = `${input.driverKind}_default`;
  const runRecord = {
    id: `run_${suffix}_1`, chatId: input.chatId, turnId: turn.id, attempt: 1, driverKind: input.driverKind, instanceId,
    selection: { instanceId, model: "model-1" }, interactionMode: "default", permissionMode: "supervised",
    status: "accepted", historyBoundarySeq: 0,
    capabilitySnapshot: {
      revision: "catalog_1", rootChat: true, attachments: ["file"], resources: ["file", "folder", "project"], tools: ["read", "write"],
      approvals: true, userInput: true, resume: true, cancellation: true, steering: "same_run", worktrees: "optional",
      interactionModes: ["default"], permissionModes: ["supervised"],
    },
    ...(input.executionRoot ? { executionRoot: input.executionRoot, executionRootFingerprint: input.executionRootFingerprint } : {}),
    createdAt: now, updatedAt: now,
  } as CanonicalChatRun;
  await repository.admitTurn(who, { chatId: input.chatId, baseRevision: 0, message, turn, run: runRecord });
  if (input.state !== undefined) {
    await repository.updateAdapterState(who, { chatId: input.chatId, runId: runRecord.id, driverKind: input.driverKind, instanceId, schemaVersion: 1, state: input.state });
  }
  return `chat:${input.chatId}/${runRecord.id}`;
}

/** The coding-agent thread store's own file, as the Codex/OpenCode runners leave it. */
async function codingThread(input: { threadId: string; providerId: string; conversationId: string; providerThreadId?: string; ownerId?: string }) {
  await mkdir(join(home, "system", "coding-agents"), { recursive: true });
  await writeFile(join(home, "system", "coding-agents", "threads.json"), JSON.stringify({ version: 1, events: [], threads: [{
    id: input.threadId, providerId: input.providerId, title: "Coding", status: "completed", attention: "none", createdAt: now, updatedAt: now,
    ownerId: input.ownerId ?? OWNER, clientRequestId: "req_thread_1",
    providerResumeState: { conversationId: input.conversationId, ...(input.providerThreadId ? { providerThreadId: input.providerThreadId } : {}) },
  }] }));
}

beforeEach(async () => {
  process.env.PLATFORM_JWT_SECRET = SECRET;
  process.env.MATRIX_HANDLE = "owner";
  delete process.env.MATRIX_AUTH_ALLOW_INSECURE_DEV;
  readerCalls = [];
  readTerminalNativeSession = undefined;
  home = await mkdtemp(join(tmpdir(), "resume-facts-"));
  await mkdir(join(home, "projects", "demo"), { recursive: true });
  const project = { id: "proj_demo", slug: "demo", localPath: join(home, "projects", "demo") };
  executionRoots = createChatExecutionRootResolver({
    homePath: home,
    projects: { getProjectById: async () => ({ ok: true, project }), resolveProjectWorkingDirectory: async (p) => p.localPath },
    worktrees: { getWorktree: async () => ({ ok: false, status: 404, error: "missing" }) },
  });
  pglite = await createTestPGlite();
  repository = new ChatRepository(pglite.dialect);
  await repository.bootstrap();
});
afterEach(async () => {
  clearOperationHandlers();
  unbindPublicApi();
  process.env = { ...saved };
  await repository.kysely.destroy();
  await rm(home, { recursive: true, force: true });
});

// Faults: the copied command reopens the wrong session (another owner's, a recycled pane's, a rewound
// run's), runs an unvalidated id through a shell, points at a folder outside the home, or reaches an
// app, a view or a token without agents.read.
describe("agents.sessions.resumeCommand", () => {
  it("gives a Claude Chat run's native session, its exact command and the home folder it ran in", async () => {
    const sessionRef = await run({ chatId: "chat_claude_home", driverKind: "claude_code", state: { sessionId: CLAUDE_SESSION, model: "opus" } });
    expect(await call({ sessionRef })).toEqual({ status: 200, body: { ok: true, result: {
      available: true, harness: "claude", sessionId: CLAUDE_SESSION, command: `claude --resume ${CLAUDE_SESSION}`, cwd: "",
    } } });
  });

  it("uses the Project folder a Claude run executed in, and hides it once the Project resolves elsewhere", async () => {
    const ref = { kind: "project" as const, projectId: "proj_demo" };
    const resolved = await executionRoots.resolve(owner, ref);
    const sessionRef = await run({ chatId: "chat_claude_project", driverKind: "claude_code", state: { sessionId: CLAUDE_SESSION },
      executionRoot: ref, executionRootFingerprint: resolved.fingerprint });
    expect((await call({ sessionRef })).body.result).toMatchObject({ available: true, cwd: "projects/demo" });

    const moved = await run({ chatId: "chat_claude_moved", driverKind: "claude_code", state: { sessionId: CLAUDE_SESSION },
      executionRoot: ref, executionRootFingerprint: "f".repeat(64) });
    expect((await call({ sessionRef: moved })).body.result).toEqual({ available: false, reason: "no_native_session" });
  });

  it("gives a Codex Chat run's native thread id from the thread store and its root Chat workspace", async () => {
    const conversationId = "sess_codexroot1";
    await mkdir(join(home, "temporary", "root-chat-workspaces", conversationId), { recursive: true });
    await codingThread({ threadId: "thread_codexroot1", providerId: "codex", conversationId, providerThreadId: CODEX_THREAD });
    const sessionRef = await run({ chatId: "chat_codex_root", driverKind: "codex", state: { conversationId: "thread_codexroot1", runId: "run_codex_root_1" } });
    expect(await call({ sessionRef })).toEqual({ status: 200, body: { ok: true, result: {
      available: true, harness: "codex", sessionId: CODEX_THREAD, command: `codex resume ${CODEX_THREAD}`,
      cwd: `temporary/root-chat-workspaces/${conversationId}`,
    } } });
  });

  it("gives an OpenCode Chat run's session and the folder OpenCode recorded with it", async () => {
    await codingThread({ threadId: "thread_opencode1", providerId: "opencode",
      conversationId: JSON.stringify({ s: "ses_4f1c2d3e5ffeAbCd", c: join(home, "projects", "demo") }) });
    const sessionRef = await run({ chatId: "chat_opencode_run", driverKind: "opencode", state: { conversationId: "thread_opencode1" } });
    expect((await call({ sessionRef })).body.result).toEqual({
      available: true, harness: "opencode", sessionId: "ses_4f1c2d3e5ffeAbCd", command: "opencode --session ses_4f1c2d3e5ffeAbCd", cwd: "projects/demo",
    });
  });

  it("refuses native ids that fail the harness format instead of shell-quoting them into a command", async () => {
    const claude = await run({ chatId: "chat_claude_badid", driverKind: "claude_code", state: { sessionId: "not-a-uuid_1" } });
    expect((await call({ sessionRef: claude })).body.result).toEqual({ available: false, reason: "no_native_session" });
    await codingThread({ threadId: "thread_codexbad1", providerId: "codex", conversationId: "sess_codexbad1", providerThreadId: "abc-def" });
    await mkdir(join(home, "temporary", "root-chat-workspaces", "sess_codexbad1"), { recursive: true });
    const codex = await run({ chatId: "chat_codex_badid", driverKind: "codex", state: { conversationId: "thread_codexbad1" } });
    expect((await call({ sessionRef: codex })).body.result).toEqual({ available: false, reason: "no_native_session" });
  });

  it("hides sessions with no verified native id: unrecorded, protected, another owner's thread, or a folder that escapes home", async () => {
    const none = await run({ chatId: "chat_claude_none", driverKind: "claude_code" });
    const guarded = await run({ chatId: "chat_claude_guard", driverKind: "claude_code", state: { sessionId: CLAUDE_SESSION, canonicalHistoryRequired: true } });
    await codingThread({ threadId: "thread_foreign1", providerId: "codex", conversationId: "sess_foreign1", providerThreadId: CODEX_THREAD, ownerId: "user_someone_else" });
    const foreign = await run({ chatId: "chat_codex_foreign", driverKind: "codex", state: { conversationId: "thread_foreign1" } });
    for (const sessionRef of [none, guarded, foreign]) {
      expect((await call({ sessionRef })).body.result, sessionRef).toEqual({ available: false, reason: "no_native_session" });
    }
    const outside = await mkdtemp(join(tmpdir(), "resume-outside-"));
    await mkdir(join(home, "temporary", "root-chat-workspaces"), { recursive: true });
    await symlink(outside, join(home, "temporary", "root-chat-workspaces", "sess_escape1"));
    await codingThread({ threadId: "thread_escape1", providerId: "codex", conversationId: "sess_escape1", providerThreadId: CODEX_THREAD });
    const escape = await run({ chatId: "chat_codex_escape", driverKind: "codex", state: { conversationId: "thread_escape1" } });
    expect((await call({ sessionRef: escape })).body.result).toEqual({ available: false, reason: "no_native_session" });
    await rm(outside, { recursive: true, force: true });
  });

  it("answers harness_unsupported for harnesses without a promised terminal resume, and not_found for another owner's run", async () => {
    const pi = await run({ chatId: "chat_pi_run", driverKind: "pi", state: { conversationId: "thread_pi1" } });
    expect((await call({ sessionRef: pi })).body.result).toEqual({ available: false, reason: "harness_unsupported" });
    const foreign = await run({ chatId: "chat_foreign_run", driverKind: "claude_code", state: { sessionId: CLAUDE_SESSION }, who: otherOwner });
    expect(await call({ sessionRef: foreign })).toEqual({ status: 200, body: { ok: true, result: { available: false, reason: "not_found" } } });
    expect((await call({ sessionRef: "chat:chat_missing/run_missing_1" })).body.result).toEqual({ available: false, reason: "not_found" });
  });

  it("checks a terminal pane's incarnation and never invents a native id for it", async () => {
    const sessionRef = `terminal:${WORKSPACE}:${TAB}`;
    expect(await call({ sessionRef })).toMatchObject({ status: 400, body: { ok: false, error: { code: "invalid_request" } } });
    expect((await call({ sessionRef, incarnation: `ti_${"d".repeat(32)}` })).body.result).toEqual({ available: false, reason: "incarnation_mismatch" });
    expect((await call({ sessionRef, incarnation: INCARNATION })).body.result).toEqual({ available: false, reason: "no_native_session" });
    expect((await call({ sessionRef: `terminal:${WORKSPACE}:tt_${"e".repeat(32)}`, incarnation: INCARNATION })).body.result)
      .toEqual({ available: false, reason: "not_found" });
  });

  it("rejects malformed references and an incarnation on a Chat reference", async () => {
    for (const body of [
      { sessionRef: "chat:../etc/passwd" }, { sessionRef: "terminal:tws_x:tt_y", incarnation: INCARNATION },
      { sessionRef: "chat:chat_a/run_a_1", incarnation: INCARNATION }, { sessionRef: "chat:chat_a/run_a_1", extra: true },
    ]) expect((await call(body)).status, JSON.stringify(body)).toBe(400);
  });

  it("requires agents.read for a token, and refuses apps, views and anyone who is not the computer's owner", async () => {
    const sessionRef = await run({ chatId: "chat_claude_scope", driverKind: "claude_code", state: { sessionId: CLAUDE_SESSION } });
    const denied = await call({ sessionRef }, ["system.read"]);
    expect(denied.status).toBe(403);
    expect(JSON.stringify(denied.body)).not.toContain(CLAUDE_SESSION);

    gateway();
    const handler = createOperationHandlerLookup({ isEnabled: async () => true })("agents.sessions.resumeCommand")!;
    expect(await handler({ userId: OWNER, source: "jwt" } as never, { sessionRef }, { identity: "app_notes", binding: "app" }))
      .toMatchObject({ ok: false, error: { code: "denied" } });
    expect(await handler({ userId: "user_collaborator", source: "jwt" } as never, { sessionRef }))
      .toMatchObject({ ok: false, error: { code: "denied" } });
    expect(await handler({ userId: OWNER, source: "jwt" } as never, { sessionRef })).toMatchObject({ ok: true, result: { available: true } });
  });
});

// Faults: a terminal row copies another pane's or an older incarnation's conversation (same-cwd sibling,
// reused tab id, stale hook), trusts the producer's id or folder without checking it, or asks the producer
// for a caller who is not the computer's owner.
describe("agents.sessions.resumeCommand on terminal rows (WS-1 native session reader)", () => {
  const sessionRef = `terminal:${WORKSPACE}:${TAB}`;
  /** WS-1's reader is keyed by the exact pane: facts exist here only for the given keys. */
  function reader(byTab: Record<string, Awaited<ReturnType<TerminalNativeSessionFactsReader>>>): TerminalNativeSessionFactsReader {
    return async (key) => {
      readerCalls.push(key);
      return byTab[`${key.tabId}|${key.incarnation}`] ?? null;
    };
  }
  const claudeFacts = { harness: "claude" as const, nativeSessionId: CLAUDE_SESSION, cwd: "projects/demo" };

  it("gives the pane's own Claude conversation, asked with this owner, computer and current incarnation", async () => {
    readTerminalNativeSession = reader({ [`${TAB}|${INCARNATION}`]: claudeFacts });
    expect(await call({ sessionRef, incarnation: INCARNATION })).toEqual({ status: 200, body: { ok: true, result: {
      available: true, harness: "claude", sessionId: CLAUDE_SESSION, command: `claude --resume ${CLAUDE_SESSION}`, cwd: "projects/demo",
    } } });
    expect(readerCalls).toEqual([{ ownerId: OWNER, computerId: COMPUTER, workspaceId: WORKSPACE, tabId: TAB, incarnation: INCARNATION }]);
  });

  it("never reads facts for a reused tab id: a stale row incarnation stops before the reader", async () => {
    const older = `ti_${"1".repeat(32)}`;
    // The producer still holds the previous incarnation's conversation for this tab id.
    readTerminalNativeSession = reader({ [`${TAB}|${older}`]: claudeFacts });
    expect((await call({ sessionRef, incarnation: older })).body.result).toEqual({ available: false, reason: "incarnation_mismatch" });
    expect(readerCalls).toEqual([]);
    expect((await call({ sessionRef, incarnation: INCARNATION })).body.result).toEqual({ available: false, reason: "no_native_session" });
    expect(readerCalls.map((key) => key.incarnation)).toEqual([INCARNATION]);
  });

  it("answers no_native_session for a stale hook, and never returns a same-folder sibling pane's conversation", async () => {
    readTerminalNativeSession = reader({ [`${SIBLING_TAB}|${SIBLING_INCARNATION}`]: claudeFacts });
    expect((await call({ sessionRef, incarnation: INCARNATION })).body.result).toEqual({ available: false, reason: "no_native_session" });
    expect(readerCalls.map((key) => key.tabId)).toEqual([TAB]);
  });

  it("refuses callers outside the owner boundary before the reader is asked", async () => {
    readTerminalNativeSession = reader({ [`${TAB}|${INCARNATION}`]: claudeFacts });
    gateway();
    const handler = createOperationHandlerLookup({ isEnabled: async () => true })("agents.sessions.resumeCommand")!;
    const input = { sessionRef, incarnation: INCARNATION };
    expect(await handler({ userId: "user_collaborator", source: "jwt" } as never, input)).toMatchObject({ ok: false, error: { code: "denied" } });
    expect(await handler({ userId: OWNER, source: "jwt" } as never, input, { identity: "app_notes", binding: "app" }))
      .toMatchObject({ ok: false, error: { code: "denied" } });
    expect(readerCalls).toEqual([]);
  });

  it("re-checks the producer's id and folder: a bad id, an escaping, missing or symlinked folder, or an unknown harness are not trusted", async () => {
    const outside = await mkdtemp(join(tmpdir(), "resume-outside-"));
    await symlink(outside, join(home, "projects", "linked"));
    for (const facts of [
      { ...claudeFacts, nativeSessionId: "not-a-uuid; rm -rf ~" },
      { ...claudeFacts, cwd: "../outside" },
      { ...claudeFacts, cwd: "/etc" },
      { ...claudeFacts, cwd: "projects/missing" },
      { ...claudeFacts, cwd: "projects/linked" },
    ]) {
      readTerminalNativeSession = reader({ [`${TAB}|${INCARNATION}`]: facts });
      expect((await call({ sessionRef, incarnation: INCARNATION })).body.result, JSON.stringify(facts)).toEqual({ available: false, reason: "no_native_session" });
    }
    readTerminalNativeSession = reader({ [`${TAB}|${INCARNATION}`]: { ...claudeFacts, harness: "pi" as never } });
    expect((await call({ sessionRef, incarnation: INCARNATION })).body.result).toEqual({ available: false, reason: "harness_unsupported" });
    await rm(outside, { recursive: true, force: true });
  });

  it("answers unavailable when the reader fails, without echoing its error", async () => {
    readTerminalNativeSession = async () => { throw new Error("producer database at /home/matrix/secret failed"); };
    const failed = await call({ sessionRef, incarnation: INCARNATION });
    expect(failed).toMatchObject({ status: 503, body: { ok: false, error: { code: "unavailable" } } });
    expect(JSON.stringify(failed.body)).not.toContain("secret");
  });
});
