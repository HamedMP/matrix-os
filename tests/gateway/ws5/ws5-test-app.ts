import { Hono } from "hono";
import { ChatRepository } from "../../../packages/gateway/src/chat/repository.js";
import { createCanonicalChatService } from "../../../packages/gateway/src/chat/service.js";
import { createCanonicalChatRoutes } from "../../../packages/gateway/src/chat/routes.js";
import { registerWs5ChatRoutes } from "../../../packages/gateway/src/chat/ws5-chat-routes.js";
import { createCollaborationTestDatabase } from "../collaboration-test-support.js";

/** The real WS-5 and canonical chat routes over a PGlite database, mounted in production order. */
export async function createWs5TestApp(userId = "user_ws5_owner") {
  const fixture = await createCollaborationTestDatabase();
  const chats = new ChatRepository(fixture.db);
  await chats.bootstrap();
  let currentUser = userId;
  const getPrincipal = () => ({ source: "jwt" as const, userId: currentUser });
  const app = new Hono();
  registerWs5ChatRoutes({ app, chatRepository: chats, orchestrator: null, getPrincipal });
  app.route("/", createCanonicalChatRoutes({ service: createCanonicalChatService(chats), getPrincipal }));
  const request = async (path: string, method: "GET" | "POST" | "PATCH" | "DELETE", body?: unknown) => {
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
