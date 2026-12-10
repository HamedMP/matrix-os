import { expect, it } from "vitest";
import { createPlatformDb } from "../../packages/gateway/src/platform-db.js";
import { createTestPGlite } from "../helpers/pglite-test-helper.js";

it("keeps the most recent retry diagnosis for the owning connection revision", async () => {
  const instance = await createTestPGlite();
  const db = createPlatformDb({ dialect: instance.dialect });
  try {
    await db.migrate();
    const owner = await db.createUser({ clerkId: "user_mcp", handle: "fixture", displayName: "Owner",
      email: "owner@example.test", containerId: "fixture" });
    const other = await db.createUser({ clerkId: "user_other", handle: "other", displayName: "Other",
      email: "other@example.test", containerId: "other" });
    const server = await db.createCustomMcpServer({ userId: owner.id, name: "Test", url: "https://example.test/mcp",
      authMode: "none", pendingExpiresAt: new Date() });
    const failure = { revision: server.revision, attempts: 3, lastError: "unreachable" } as const;
    await db.recordCustomMcpDiagnostics(other.id, server.id, failure);
    expect(await db.listCustomMcpDiagnostics(owner.id)).toEqual(new Map());
    await db.recordCustomMcpDiagnostics(owner.id, server.id, failure);
    expect((await db.listCustomMcpDiagnostics(owner.id)).get(server.id)).toEqual(failure);
    expect(await db.listCustomMcpDiagnostics(other.id)).toEqual(new Map());
    const turnedOff = await db.updateCustomMcpServer(server.id, owner.id, server.revision, { status: "disabled", enabled: false });
    expect(turnedOff?.status).toBe("disabled");
    await db.recordCustomMcpDiagnostics(owner.id, server.id, failure);
    expect(await db.listCustomMcpDiagnostics(owner.id)).toEqual(new Map());
  } finally {
    await db.destroy();
  }
});
