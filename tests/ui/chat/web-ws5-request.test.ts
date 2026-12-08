import { expect, it } from "vitest";
import { webWs5Request } from "../../../shell/src/components/chat/web-ws5-chat-client.js";

// Fault: Web drops the gateway's error code, so a duplicate memory looks like an edit conflict.
it("keeps the gateway's short error code and drops anything else", async () => {
  const respond = (body: unknown) => async () => new Response(JSON.stringify(body), { status: 409, headers: { "content-type": "application/json" } });
  await expect(webWs5Request(respond({ error: { code: "duplicate" } }) as typeof fetch, "")("/api/memory/x", "PATCH", {}))
    .rejects.toMatchObject({ status: 409, code: "duplicate" });
  const odd = await webWs5Request(respond({ error: { code: "pg: relation memory_items" } }) as typeof fetch, "")("/api/memory/x", "PATCH", {}).catch((error: unknown) => error);
  expect(odd).toMatchObject({ status: 409 });
  expect((odd as { code?: string }).code).toBeUndefined();
});
