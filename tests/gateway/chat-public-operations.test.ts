import { Hono } from "hono";
import { sql } from "kysely";
import type { KyselyPGlite } from "kysely-pglite";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { CanonicalChatMessage, CanonicalChatRun, CanonicalChatTurn } from "@matrix-os/contracts";
import { authMiddleware } from "../../packages/gateway/src/auth";
import { ChatRepository } from "../../packages/gateway/src/chat/repository";
import { createCanonicalChatService, createUnavailableCanonicalChatService } from "../../packages/gateway/src/chat/service";
import { registerChatOperations } from "../../packages/gateway/src/chat/operations";
import { unbindPublicApi } from "../../packages/gateway/src/public-api/define-route";
import { clearOperationHandlers } from "../../packages/gateway/src/public-api/operation-handlers";
import { registerPublicApi } from "../../packages/gateway/src/public-api/register";
import { issueApiAccessJwt } from "../../packages/platform/src/api-tokens/exchange";
import { createTestPGlite } from "../helpers/pglite-test-helper.js";

const SECRET = "s".repeat(40);
const OWNER = "user_chat_owner";
const owner = { type: "personal" as const, ownerId: OWNER };
const otherOwner = { type: "personal" as const, ownerId: "user_someone_else" };
const saved = { ...process.env };
let pglite: InstanceType<typeof KyselyPGlite>;
let repository: ChatRepository;
let service: Parameters<typeof registerChatOperations>[0]["service"];

async function token(scopes: string[]) {
  const issued = await issueApiAccessJwt({ secret: SECRET, owner: OWNER, token: {
    id: "tok_chatschatschatschats", name: "Studio", bundle: "custom", scopes, computers: null, audience: "user", last4: "abcd",
    createdAt: new Date().toISOString(), expiresAt: new Date(Date.now() + 86_400_000).toISOString(), lastUsedAt: null, revokedAt: null,
  } });
  return issued!.accessToken;
}

function gateway() {
  unbindPublicApi();
  const app = new Hono();
  app.use("*", authMiddleware("owner-runtime-token"));
  registerPublicApi(app, {
    env: { NODE_ENV: "production", MATRIX_FLAGS: "studio_v2,studio_v2_api", MATRIX_CLERK_USER_ID: OWNER, MATRIX_RUNTIME_SLOT: "build", UPGRADE_TOKEN: "machine-token" },
    version: "1.0.0", terminal: null, terminalOwnerIds: [OWNER], ownerDb: () => repository.kysely as never,
  });
  // As in server.ts: the Chat routes register their operations after the public API is bound.
  registerChatOperations({ service });
  return app;
}

async function call(op: string, body: unknown, scopes: string[] = ["chats.read"]) {
  const response = await gateway().request(`/api/v1/${op}`, {
    method: "POST",
    headers: { authorization: `Bearer ${await token(scopes)}`, "content-type": "application/json" },
    body: JSON.stringify(body),
  });
  return { status: response.status, body: await response.json() as any };
}

async function chat(id: string, title: string, activityAt: string, who = owner) {
  await repository.create(who, { id, clientRequestId: `req_${id.slice(5)}`, title });
  await sql`UPDATE chats SET activity_at = ${activityAt}::timestamptz WHERE id = ${id}`.execute(repository.kysely);
}

const now = "2026-12-01T00:00:00.000Z";
async function userMessage(chatId: string, parts: CanonicalChatMessage["parts"]) {
  const message: CanonicalChatMessage = {
    id: `msg_${chatId.slice(5)}_1`, chatId, seq: 1, role: "user", state: "committed", purpose: "ai_request",
    turnId: `cturn_${chatId.slice(5)}_1`, parts, createdAt: now,
  };
  const turn: CanonicalChatTurn = {
    id: message.turnId!, chatId, clientRequestId: `req_${chatId.slice(5)}_turn`, baseMessageSeq: 0,
    inputMessageId: message.id, status: "accepted", createdAt: now, updatedAt: now,
  };
  const run: CanonicalChatRun = {
    id: `run_${chatId.slice(5)}_1`, chatId, turnId: turn.id, attempt: 1, driverKind: "codex", instanceId: "codex_default",
    selection: { instanceId: "codex_default", model: "gpt-5.6-sol" }, interactionMode: "default", permissionMode: "supervised",
    status: "accepted", historyBoundarySeq: 0,
    capabilitySnapshot: {
      revision: "catalog_1", rootChat: true, attachments: ["file"], resources: ["file", "folder", "project"], tools: ["read", "write"],
      approvals: true, userInput: true, resume: true, cancellation: true, steering: "same_run", worktrees: "optional",
      interactionModes: ["default"], permissionModes: ["supervised"],
    },
    createdAt: now, updatedAt: now,
  };
  await repository.admitTurn(owner, { chatId, baseRevision: 0, message, turn, run });
}

beforeEach(async () => {
  process.env.PLATFORM_JWT_SECRET = SECRET;
  process.env.MATRIX_HANDLE = "owner";
  delete process.env.MATRIX_AUTH_ALLOW_INSECURE_DEV;
  pglite = await createTestPGlite();
  repository = new ChatRepository(pglite.dialect);
  await repository.bootstrap();
  service = createCanonicalChatService(repository);
});
afterEach(async () => {
  clearOperationHandlers();
  unbindPublicApi();
  process.env = { ...saved };
  await repository.kysely.destroy();
});

// Faults: an outside agent reads another owner's Chats, reads without `chats.read`, gets an unbounded page,
// or receives provider bindings, owner scopes, file paths or raw errors through the public API.
describe("chats.* public operations", () => {
  it("lists the owner's Chats newest first, pages with a cursor, and never includes another owner's", async () => {
    await chat("chat_ops_old", "Old plan", "2026-12-01T00:00:00.000Z");
    await chat("chat_ops_mid", "Middle plan", "2026-12-02T00:00:00.000Z");
    await chat("chat_ops_new", "New plan", "2026-12-03T00:00:00.000Z");
    await chat("chat_ops_foreign", "Foreign plan", "2026-12-04T00:00:00.000Z", otherOwner);

    const first = await call("chats.list", { limit: 2 });
    expect(first.status).toBe(200);
    expect(first.body.result.items.map((item: any) => item.chat.id)).toEqual(["chat_ops_new", "chat_ops_mid"]);
    expect(first.body.result.nextCursor).toMatch(/^chatcur_/);
    const second = await call("chats.list", { limit: 2, cursor: first.body.result.nextCursor });
    expect(second.body.result.items.map((item: any) => item.chat.id)).toEqual(["chat_ops_old"]);
    expect(second.body.result.nextCursor).toBeUndefined();

    const item = first.body.result.items[0];
    expect(item.chat).toMatchObject({ id: "chat_ops_new", title: "New plan", lifecycle: "active", messageCount: 0 });
    expect(item.chat.ownerScope).toBeUndefined();
    expect(item.providerBinding).toBeUndefined();
  });

  it("bounds the list page and rejects unknown or malformed input", async () => {
    expect((await call("chats.list", { limit: 101 })).status).toBe(400);
    expect((await call("chats.list", { limit: 0 })).status).toBe(400);
    expect((await call("chats.list", { cursor: "not-a-cursor" })).status).toBe(400);
    expect((await call("chats.list", { ownerId: "user_someone_else" })).status).toBe(400);
    const invalid = await call("chats.list", { limit: "ten" });
    expect(invalid.body).toMatchObject({ ok: false, error: { code: "invalid_request" } });
  });

  it("searches titles with a trimmed, bounded query and pages the matches", async () => {
    await chat("chat_ops_nebula_a", "Nebula one", "2026-12-01T00:00:00.000Z");
    await chat("chat_ops_nebula_b", "Nebula two", "2026-12-02T00:00:00.000Z");
    await chat("chat_ops_other", "Groceries", "2026-12-03T00:00:00.000Z");
    await chat("chat_ops_nebula_foreign", "Nebula private", "2026-12-03T00:00:00.000Z", otherOwner);

    const first = await call("chats.search", { query: "  Nebula  ", limit: 1 });
    expect(first.status).toBe(200);
    expect(first.body.result.items).toHaveLength(1);
    const second = await call("chats.search", { query: "Nebula", limit: 1, cursor: first.body.result.nextCursor });
    expect(second.status).toBe(200);
    const ids = [...first.body.result.items, ...second.body.result.items].map((item: any) => item.chat.id);
    expect(new Set(ids)).toEqual(new Set(["chat_ops_nebula_a", "chat_ops_nebula_b"]));

    expect((await call("chats.search", { query: "   " })).status).toBe(400);
    expect((await call("chats.search", { query: "x".repeat(201) })).status).toBe(400);
    expect((await call("chats.search", { query: "Nebula", limit: 101 })).status).toBe(400);
  });

  it("gets one Chat with its message text and keeps attachment paths out", async () => {
    await chat("chat_ops_detail", "Detail plan", now);
    await userMessage("chat_ops_detail", [
      { type: "text", text: "Summarise the launch notes" },
      { type: "attachment_reference", attachmentId: "att_1", kind: "file", label: "notes.md", ownerReference: "projects/launch/notes.md" },
    ]);

    const detail = await call("chats.get", { chatId: "chat_ops_detail" });
    expect(detail.status).toBe(200);
    expect(detail.body.result.record.chat).toMatchObject({ id: "chat_ops_detail", title: "Detail plan" });
    expect(detail.body.result.messages).toEqual([
      { id: "msg_ops_detail_1", seq: 1, role: "user", text: "Summarise the launch notes", createdAt: now },
    ]);
    const wire = JSON.stringify(detail.body);
    expect(wire).not.toContain("projects/launch/notes.md");
    expect(wire).not.toContain("codex_default");
    expect(wire).not.toContain("ownerScope");
  });

  it("answers not_found for an unknown or another owner's Chat, and invalid_request for a bad id", async () => {
    await chat("chat_ops_foreign_detail", "Private", now, otherOwner);
    expect(await call("chats.get", { chatId: "chat_ops_missing" })).toMatchObject({ status: 404, body: { ok: false, error: { code: "not_found" } } });
    expect(await call("chats.get", { chatId: "chat_ops_foreign_detail" })).toMatchObject({ status: 404, body: { ok: false, error: { code: "not_found" } } });
    expect((await call("chats.get", { chatId: "../etc/passwd" })).status).toBe(400);
    expect((await call("chats.get", { chatId: "chat_ops_missing", limit: 101 })).status).toBe(400);
  });

  it("requires chats.read", async () => {
    await chat("chat_ops_scoped", "Scoped", now);
    for (const [op, body] of [["chats.list", {}], ["chats.search", { query: "Scoped" }], ["chats.get", { chatId: "chat_ops_scoped" }]] as const) {
      const denied = await call(op, body, ["system.read"]);
      expect(denied.status, op).toBe(403);
      expect(JSON.stringify(denied.body)).not.toContain("Scoped");
    }
  });

  it("answers unavailable, not not_found, when the Chat store is not configured", async () => {
    service = createUnavailableCanonicalChatService();
    expect(await call("chats.list", {})).toMatchObject({ status: 503, body: { ok: false, error: { code: "unavailable" } } });
    expect(await call("chats.get", { chatId: "chat_ops_missing" })).toMatchObject({ status: 503, body: { ok: false, error: { code: "unavailable" } } });
  });
});
