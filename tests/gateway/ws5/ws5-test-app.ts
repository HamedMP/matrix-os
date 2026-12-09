import { Hono } from "hono";
import { sql, type Kysely } from "kysely";
import type { ChatDatabase } from "../../../packages/gateway/src/chat/database.js";
import { ChatRepository } from "../../../packages/gateway/src/chat/repository.js";
import { createCanonicalChatService } from "../../../packages/gateway/src/chat/service.js";
import { createCanonicalChatRoutes } from "../../../packages/gateway/src/chat/routes.js";
import { registerWs5ChatRoutes, type Ws5ChatRouteOptions } from "../../../packages/gateway/src/chat/ws5-chat-routes.js";
import { createCollaborationTestDatabase } from "../collaboration-test-support.js";
import { chatDefaultsCatalog } from "../../ui/chat/chat-defaults-fixtures.js";

/** Dev-build flags: every Studio v2 flag on, as `MATRIX_FLAGS=all` sets it. */
export const WS5_TEST_ENV = { MATRIX_FLAGS: "all" } as const;

/** The Provider V3 catalog the test gateway offers: the defaults fixtures plus their `*_default` twins. */
function ws5TestProviderCatalog() {
  const catalog = chatDefaultsCatalog();
  const twins = catalog.instances.map((instance) => ({ ...instance, id: instance.id.replace("_fixture", "_default"),
    ...(instance.defaultSelection ? { defaultSelection: { ...instance.defaultSelection, instanceId: instance.id.replace("_fixture", "_default") } } : {}) }));
  return { ...catalog, instances: [...catalog.instances, ...twins] };
}

/** The real WS-5 and canonical chat routes over a PGlite database, mounted in production order. */
export async function createWs5TestApp(
  userId = "user_ws5_owner",
  /** The run canceller the WS-5 routes get; none by default, as on a gateway without orchestration. */
  options: {
    orchestrator?: (chats: ChatRepository) => Ws5ChatRouteOptions["orchestrator"];
    metadataOnly?: boolean;
  } = {},
) {
  const fixture = await createCollaborationTestDatabase();
  const chats = new ChatRepository(fixture.db, false, undefined, options.metadataOnly ? { contentProjectionMode: "metadata-only" } : {});
  await chats.bootstrap();
  let currentUser = userId;
  const getPrincipal = () => ({ source: "jwt" as const, userId: currentUser });
  const app = new Hono();
  const providerCatalog = ws5TestProviderCatalog();
  registerWs5ChatRoutes({ app, chatRepository: chats, orchestrator: options.orchestrator?.(chats) ?? null, getPrincipal, env: WS5_TEST_ENV,
    providerCatalog: { getCatalog: async () => providerCatalog } });
  app.route("/", createCanonicalChatRoutes({ service: createCanonicalChatService(chats), getPrincipal }));
  const request = async (path: string, method: "GET" | "POST" | "PATCH" | "PUT" | "DELETE", body?: unknown) => {
    const response = await app.request(path, {
      method,
      ...(body === undefined ? {} : { headers: { "content-type": "application/json" }, body: JSON.stringify(body) }),
    });
    const json: unknown = await response.json();
    if (!response.ok) throw Object.assign(new Error(`HTTP ${response.status}`), { status: response.status, body: json });
    return json;
  };
  return {
    app, chats, fixture, request,
    owner: () => ({ type: "personal" as const, ownerId: currentUser }),
    actAs(id: string) { currentUser = id; },
    destroy: () => fixture.destroy(),
  };
}

/**
 * Seed `count` committed messages (user/assistant pairs, one turn per pair) into an existing chat, the way
 * admission and run finish leave them. Returns the message ids in seq order.
 */
export async function seedChatMessages(db: Kysely<ChatDatabase>, chatId: string, count: number, startSeq = 1): Promise<string[]> {
  const ids: string[] = [];
  let turnId = "";
  const messages = [];
  const turns = [];
  for (let index = 0; index < count; index++) {
    const seq = startSeq + index;
    const role = seq % 2 === 1 ? "user" : "assistant";
    const id = `msg_seed_${chatId.slice(5)}_${seq}`;
    const text = role === "user" ? `question ${seq}` : `answer ${seq}`;
    if (role === "user") {
      turnId = `cturn_seed_${chatId.slice(5)}_${seq}`;
      turns.push({ id: turnId, chat_id: chatId, client_request_id: `req_seed_${seq}`, base_message_seq: seq - 1,
        input_message_id: id, status: "completed" as const, created_at: new Date(Date.UTC(2026, 11, 1, 0, 0, seq)).toISOString(),
        updated_at: new Date(Date.UTC(2026, 11, 1, 0, 0, seq)).toISOString() });
    }
    ids.push(id);
    messages.push({ id, chat_id: chatId, seq, role, state: "committed", purpose: role === "user" ? "ai_request" : "assistant",
      turn_id: turnId || null, run_id: null, actor_id: role === "user" ? "user_ws5_owner" : null,
      parts: JSON.stringify([{ type: "text", text }]), byte_count: 40, search_text: text,
      created_at: new Date(Date.UTC(2026, 11, 1, 0, 0, seq)).toISOString() });
  }
  for (let offset = 0; offset < messages.length; offset += 500) {
    const batch = messages.slice(offset, offset + 500);
    await db.insertInto("chat_messages").values(batch.map((m) => ({ ...m, parts: sql`${m.parts}::jsonb` })) as never).execute();
    const batchTurns = turns.filter((t) => batch.some((m) => m.id === t.input_message_id));
    if (batchTurns.length) await db.insertInto("chat_turns").values(batchTurns).execute();
  }
  await sql`UPDATE chats SET message_count = message_count + ${count} WHERE id = ${chatId}`.execute(db);
  return ids;
}
