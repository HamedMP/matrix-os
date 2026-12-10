import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { Hono } from "hono";
import { sql } from "kysely";
import {
  CHAT_EXPECTED_TARGET_HEADER, encodeChatExpectedTargetHeader, parseChatExpectedTargetHeader,
} from "@matrix-os/contracts";
import { authMiddleware } from "../../../packages/gateway/src/auth.js";
import { ChatRepository } from "../../../packages/gateway/src/chat/repository.js";
import { CanonicalChatOrchestrator } from "../../../packages/gateway/src/chat/orchestrator.js";
import { CanonicalChatProviderRegistry } from "../../../packages/gateway/src/chat/provider-adapter.js";
import { registerCollaborationChatRoutes } from "../../../packages/gateway/src/server/collaboration-chat-routes.js";
import { adapter, catalog } from "../chat-orchestrator-test-support.js";
import { createCollaborationTestDatabase } from "../collaboration-test-support.js";
import { seedChatMessages } from "./ws5-test-app.js";

/**
 * Spec 2798 §3.6 target guard: a Chat write names the owner and computer it is for. The cookie-routed request may
 * have reached another computer, so the receiving gateway refuses it before any write or run. Mounted through the
 * production wiring (`registerCollaborationChatRoutes` behind the real auth middleware).
 */
const OWNER = "user_guard_owner";
const TOKEN = "guard-owner-token";
const target = { ownerId: OWNER, machineId: "machine_this_mac", runtimeSlot: "primary" };
const sol = { instanceId: "codex_default", model: "gpt-5.6-sol" };
const owner = { type: "personal" as const, ownerId: OWNER };
const now = "2026-12-09T00:00:00.000Z";

let fixture: Awaited<ReturnType<typeof createCollaborationTestDatabase>>;
let chats: ChatRepository;
let orchestrator: CanonicalChatOrchestrator;
let routes: { close(): Promise<void> } | undefined;
let app: Hono;
const starts = vi.fn();

beforeEach(async () => {
  vi.stubEnv("MATRIX_FLAGS", "all");
  vi.stubEnv("MATRIX_USER_ID", OWNER);
  vi.stubEnv("MATRIX_AUTH_TOKEN", TOKEN);
  vi.stubEnv("MATRIX_MACHINE_ID", target.machineId);
  vi.stubEnv("MATRIX_RUNTIME_SLOT", target.runtimeSlot);
  starts.mockReset();
  fixture = await createCollaborationTestDatabase();
  chats = new ChatRepository(fixture.db, false);
  await chats.bootstrap();
  orchestrator = new CanonicalChatOrchestrator({ repository: chats, catalog: { getCatalog: async () => catalog() },
    adapters: new CanonicalChatProviderRegistry([adapter(async function* () {
      starts();
      yield { type: "run.completed", outcome: "completed" };
    })]),
    executionRoots: {
      resolve: async (_owner, ref) => ({ ref, fingerprint: "a".repeat(64), primaryWorkspaceRoot: "/workspace/project", projectSlug: "project" }),
      revalidate: async (_owner, provenance) => ({ ...provenance, primaryWorkspaceRoot: "/workspace/project" }),
    } });
  app = new Hono();
  app.use("*", authMiddleware(TOKEN));
  routes = registerCollaborationChatRoutes({ app, homePath: "", upgradeWebSocket: (() => {}) as never,
    canonicalChatEventStream: null, chatRepository: chats, runtimeOwnerIds: [OWNER],
    gatewayCollaboration: null, collaborationFailClosedReason: null, canonicalChatOrchestrator: orchestrator,
    canonicalChatExecutionRoots: null, canonicalChatCollaborationGuard: null, projectOwnerToolOutput: {} as never,
    canonicalChatRuntime: null, canonicalChatProviderCatalog: { getCatalog: async () => catalog() } as never,
    aiProviderService: {} as never, providerSettingsStore: {} as never });
});
afterEach(async () => {
  try { await routes?.close(); await orchestrator?.close(); await fixture?.destroy(); }
  finally { routes = undefined; vi.unstubAllEnvs(); }
});

type Headers = Record<string, string>;
const guarded = (value: typeof target | string): Headers =>
  ({ [CHAT_EXPECTED_TARGET_HEADER]: typeof value === "string" ? value : encodeChatExpectedTargetHeader(value) });
const call = (method: string, path: string, body: unknown, headers: Headers = {}, auth = true) => app.request(path, {
  method, headers: { "content-type": "application/json", ...(auth ? { authorization: `Bearer ${TOKEN}` } : {}), ...headers },
  ...(body === undefined ? {} : { body: JSON.stringify(body) }),
});
const revision = async (chatId: string) => (await chats.get(owner, chatId))!.chat.revision;

/** Everything a Chat write or run start can change: rows, revisions, queued text. */
async function state() {
  const result = await sql<Record<string, unknown>>`SELECT
    (SELECT count(*) FROM chats)::int AS chats,
    (SELECT coalesce(sum(revision), 0) FROM chats)::int AS revisions,
    (SELECT count(*) FROM chat_messages)::int AS messages,
    (SELECT count(*) FROM chat_turns)::int AS turns,
    (SELECT count(*) FROM chat_runs)::int AS runs,
    (SELECT coalesce(string_agg(parts::text, '|' ORDER BY id), '') FROM chat_queued_turns) AS queued`.execute(fixture.db);
  await orchestrator.drain();
  return { ...result.rows[0], harnessStarts: starts.mock.calls.length };
}

const CHAT = "chat_guard_main";
let messageIds: string[] = [];
async function seedChat() {
  await chats.create(owner, { id: CHAT, clientRequestId: "req_guard_main", title: "Guarded" });
  messageIds = await seedChatMessages(fixture.db as never, CHAT, 4);
}

/** A chat with an accepted run and one queued turn behind it, as the composer leaves it while a reply streams. */
const QUEUE_CHAT = "chat_guard_queue";
async function seedQueuedTurn() {
  const created = await chats.create(owner, { id: QUEUE_CHAT, clientRequestId: "req_guard_queue", title: "Queued" });
  const turnId = `cturn_${QUEUE_CHAT}_1`;
  const capabilitySnapshot = { revision: "catalog_1", rootChat: true, attachments: ["file"], resources: ["file"], tools: [],
    approvals: true, userInput: true, resume: true, cancellation: true, steering: "same_run", worktrees: "optional",
    interactionModes: ["default"], permissionModes: ["supervised"] };
  await chats.admitTurn(owner, { chatId: QUEUE_CHAT, baseRevision: created.chat.revision,
    message: { id: `msg_${QUEUE_CHAT}_1`, chatId: QUEUE_CHAT, seq: 1, role: "user", state: "committed", purpose: "ai_request",
      turnId, parts: [{ type: "text", text: "first" }], createdAt: now },
    turn: { id: turnId, chatId: QUEUE_CHAT, clientRequestId: "req_guard_queue_turn", baseMessageSeq: 0,
      inputMessageId: `msg_${QUEUE_CHAT}_1`, status: "accepted", createdAt: now, updatedAt: now },
    run: { id: `run_${QUEUE_CHAT}_1`, chatId: QUEUE_CHAT, turnId, attempt: 1, driverKind: "codex", instanceId: "codex_default",
      selection: sol, interactionMode: "default", permissionMode: "supervised", status: "accepted", historyBoundarySeq: 0,
      capabilitySnapshot, createdAt: now, updatedAt: now } as never });
  await chats.enqueueQueuedTurn(owner, { chatId: QUEUE_CHAT, baseRevision: await revision(QUEUE_CHAT),
    queuedTurnId: "qturn_guard_1", clientRequestId: "req_guard_queued", parts: [{ type: "text", text: "queued" }],
    driverKind: "codex", selection: sol, interactionMode: "default", permissionMode: "supervised",
    capabilitySnapshot: capabilitySnapshot as never, createdAt: now });
}

interface Operation {
  name: string;
  seed(): Promise<void>;
  send(headers: Headers): Promise<Response>;
  okStatus: number;
  startsHarness?: boolean;
}
const operations: Operation[] = [
  { name: "create", seed: async () => {}, okStatus: 201,
    send: (headers) => call("POST", "/api/chats", { clientRequestId: "req_guard_create", title: "New" }, headers) },
  { name: "send", seed: seedChat, okStatus: 202, startsHarness: true,
    send: async (headers) => call("POST", `/api/chats/${CHAT}/turns`, { clientRequestId: "req_guard_send",
      baseRevision: await revision(CHAT), parts: [{ type: "text", text: "hello" }], selection: sol,
      interactionMode: "default", permissionMode: "supervised" }, headers) },
  { name: "fork", seed: seedChat, okStatus: 201,
    send: (headers) => call("POST", `/api/chats/${CHAT}/fork`, { clientRequestId: "req_guard_fork" }, headers) },
  { name: "rewind", seed: seedChat, okStatus: 200,
    send: async (headers) => call("POST", `/api/chats/${CHAT}/rewind`, { clientRequestId: "req_guard_rewind",
      baseRevision: await revision(CHAT), throughMessageId: messageIds[1] }, headers) },
  { name: "queued-turn edit", seed: seedQueuedTurn, okStatus: 200,
    send: async (headers) => call("PATCH", `/api/chats/${QUEUE_CHAT}/queued-turns/qturn_guard_1`, { clientRequestId: "req_guard_edit",
      baseRevision: await revision(QUEUE_CHAT), parts: [{ type: "text", text: "edited" }] }, headers) },
];

describe.each(operations)("$name", (operation) => {
  // Fault: a write meant for This Mac lands on Main Computer (or another owner's runtime) because the cookie-routed
  // request reached the wrong gateway, or the refusal still writes rows or starts the harness.
  it("refuses another owner, machine or slot, and a runtime without identity, before any write or run", async () => {
    await operation.seed();
    const before = await state();
    for (const wrong of [{ ...target, ownerId: "user_someone_else" }, { ...target, machineId: "machine_main" },
      { ...target, runtimeSlot: "owned-2" }]) {
      const refused = await operation.send(guarded(wrong));
      expect(refused.status).toBe(409);
      expect(await refused.json()).toMatchObject({ error: { code: "chat_unavailable" } });
      expect(await state()).toEqual(before);
    }
    for (const malformed of ["not base64!", Buffer.from("{\"ownerId\":").toString("base64url"),
      encodeChatExpectedTargetHeader(target).slice(0, -3) + "A",
      Buffer.from(JSON.stringify({ ...target, extra: 1 })).toString("base64url"), "A".repeat(4096)]) {
      const invalid = await operation.send(guarded(malformed));
      expect(invalid.status).toBe(400);
      expect(await invalid.json()).toEqual({ error: "Invalid request" });
      expect(await state()).toEqual(before);
    }
    vi.stubEnv("MATRIX_MACHINE_ID", "");
    const unknown = await operation.send(guarded(target));
    expect(unknown.status).toBe(503);
    expect(JSON.stringify(await unknown.json())).not.toMatch(/MATRIX_MACHINE_ID|machine identity/);
    expect(await state()).toEqual(before);

    vi.stubEnv("MATRIX_MACHINE_ID", target.machineId);
    const accepted = await operation.send(guarded(target));
    expect(accepted.status).toBe(operation.okStatus);
    expect(await state()).not.toEqual(before);
    if (operation.startsHarness) expect(starts).toHaveBeenCalledTimes(1);
  });

  // Fault: old clients that send no target, or a runtime missing machine identity, break.
  it("is unchanged without the header, even when the runtime has no machine identity", async () => {
    await operation.seed();
    vi.stubEnv("MATRIX_MACHINE_ID", "");
    const before = await state();
    const response = await operation.send({});
    expect(response.status).toBe(operation.okStatus);
    expect(await state()).not.toEqual(before);
    if (operation.startsHarness) expect(starts).toHaveBeenCalledTimes(1);
  });
});

// Fault: the guard runs before authentication (leaking runtime identity to strangers), or blocks reads and streams.
it("checks only authenticated mutating requests", async () => {
  await seedChat();
  const wrong = guarded({ ...target, machineId: "machine_main" });
  expect((await call("POST", "/api/chats", { clientRequestId: "req_guard_anon" }, wrong, false)).status).toBe(401);
  expect((await call("GET", "/api/chats", undefined, wrong)).status).toBe(200);
  expect((await call("GET", `/api/chats/${CHAT}/rewinds/latest`, undefined, wrong)).status).toBe(200);
  expect((await call("DELETE", `/api/chats/${CHAT}`, { clientRequestId: "req_guard_delete" }, wrong)).status).toBe(409);
  expect(await chats.get(owner, CHAT)).not.toBeNull();
});

// Fault: the encoder produces a value that is not header-safe, or that the gateway decodes to another target.
it("round-trips any target through a header-safe value", () => {
  const unusual = { ownerId: "user_ü", machineId: "mac/+=\n\"é", runtimeSlot: "owned-1" };
  const value = encodeChatExpectedTargetHeader(unusual);
  expect(value).toMatch(/^[A-Za-z0-9_-]+$/);
  expect(parseChatExpectedTargetHeader(value)).toEqual({ status: "present", target: unusual });
  expect(parseChatExpectedTargetHeader(undefined)).toEqual({ status: "absent" });
  expect(parseChatExpectedTargetHeader("")).toEqual({ status: "invalid" });
  expect(() => encodeChatExpectedTargetHeader({ ...unusual, machineId: "" })).toThrow();
});
