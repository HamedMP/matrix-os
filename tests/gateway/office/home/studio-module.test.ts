import { describe, expect, it } from "vitest";
import { Hono } from "hono";
import { STUDIO_V2_MODULES } from "../../../../packages/gateway/src/server/studio-v2-startup";
import { startOfficeStudio } from "../../../../packages/gateway/src/office/gateway-wiring";

describe("WS-10 Studio v2 module", () => {
  // Fault: the office home routes are not mounted by the gateway composer.
  it("is registered once in STUDIO_V2_MODULES", () => {
    expect(STUDIO_V2_MODULES.filter((module) => module.id === "ws10-office")).toHaveLength(1);
  });

  // Fault: the flag off leaves the routes serving, or a missing database answers 404 instead of 503.
  it("mounts the REST and bridge routes, which answer unavailable when the flag is off or there is no database", async () => {
    const app = new Hono();
    const notified: string[] = [];
    const handle = await startOfficeStudio({
      app, homePath: "/nonexistent", kysely: null, env: { MATRIX_FLAGS: "" },
      officeDocuments: { onAgentEdit: () => notified.push("bound") } as never,
    });
    const post = (path: string, body: unknown) => app.request(path, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
    expect((await post("/api/office/home/list", { app: "docs", view: "recent" })).status).toBe(503);
    expect((await post("/api/bridge/office", { app: "calendar", input: { kind: "home.enabled" } })).status).toBe(503);
    expect(notified).toEqual([]);
    handle.close();
  });
});
