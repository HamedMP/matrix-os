import { describe, expect, it } from "vitest";
import { collectClientRoutes, findCoverageProblems } from "./collect.js";
import { fixture } from "./fixture.js";
import { collectGatewayRegistrations, type Registrations } from "./gateway-routes.js";
import { clientOperations, methodsOf } from "./operations.js";

const gateway = async (source: string): Promise<Registrations> =>
  collectGatewayRegistrations(await fixture({ "packages/gateway/src/a.ts": `const app = new Hono();\n${source}` }));
const FILE = "shell/src/a.ts";

describe("methods of a client route", () => {
  it("fails a method the gateway adds to a route that is already classified", async () => {
    const routes = new Map([["/api/chats/:p", [FILE]]]);
    const classified = { "GET /api/chats/:p": { planned: 2 as const } };
    const read = `app.get("/api/chats/:chatId", handler);`;
    expect(findCoverageProblems(clientOperations(routes, await gateway(read)), classified)).toEqual([]);
    const added = await gateway(`${read} app.delete("/api/chats/:chatId", limit, handler);`);
    expect(findCoverageProblems(clientOperations(routes, added), classified)).toEqual([`Unclassified route DELETE /api/chats/:p in ${FILE}`]);
  });

  it("reads on() with a method or a list, and leaves out HEAD next to GET", async () => {
    const registrations = await gateway(`
      app.on(["GET", "POST", "DELETE"], ["/api/shares", "/api/shares/:id"], limit, handler); app.on("PUT", "/api/shares", handler);
      app.on("HEAD", "/api/media", handler); app.get("/api/media", handler); app.on("HEAD", "/api/probe", handler);`);
    expect(["/api/shares", "/api/shares/:p", "/api/media", "/api/probe"].map((route) => methodsOf(route, registrations)))
      .toEqual([["DELETE", "GET", "POST", "PUT"], ["DELETE", "GET", "POST"], ["GET"], ["HEAD"]]);
  });

  it("needs ANY for an all() that answers, next to the methods named beside it", async () => {
    const registrations = await gateway(`
      app.all("/api/proxy/*", limit, (c) => forward(c)); app.get("/api/proxy/list", handler);`);
    expect(methodsOf("/api/proxy/other", registrations)).toEqual(["ANY"]);
    expect(methodsOf("/api/proxy/list", registrations)).toEqual(["ANY", "GET"]);
  });

  it("takes no method from an all() that only refuses, or from middleware", async () => {
    const registrations = await gateway(`
      const gone = (c: Context) => c.json({ error: "gone" }, 426);
      const denied = (c: Context) => { if (!ok(c)) return c.json({}, 401); return owner(c) ? null : c.json({}, 403); };
      const limit = bodyLimit({ maxSize: 1 });
      app.all("/api/a", gone); app.all("/api/b", (c) => denied(c) ?? c.json({}, 405)); app.all("/api/c", (c) => denied(c) ?? c.json({}, 200));
      app.on(["POST", "DELETE"], "/api/*", limit); app.on("PATCH", "/api/a", async (c, next) => { await next(); });
      app.get("/api/a", handler); app.get("/api/b", handler); app.get("/api/c", handler);`);
    expect(["/api/a", "/api/b", "/api/c"].map((route) => methodsOf(route, registrations))).toEqual([["GET"], ["GET"], ["ANY", "GET"]]);
  });

  it("uses the most exact pattern, so /search does not inherit the methods of /:id", async () => {
    const registrations = await gateway(`
      app.get("/api/chats/search", handler); app.get("/api/chats/:id", handler); app.delete("/api/chats/:id", handler);
      app.post("/api/words/one", handler); app.put("/api/words/two", handler); app.get("/files/*", handler);`);
    expect(["/api/chats/search", "/api/chats/:p", "/api/chats/known", "/api/words/:p", "/files/:p"].map((route) => methodsOf(route, registrations)))
      .toEqual([["GET"], ["DELETE", "GET"], ["DELETE", "GET"], ["POST", "PUT"], ["GET"]]);
  });

  it("fails an ANY marker once the gateway names the methods", async () => {
    const routes = new Map([["/api/late", [FILE]]]);
    const classified = { "ANY /api/late": { planned: 5 as const } };
    for (const unknown of [`app.route("/api/late", load(name).routes);`, `app[method]("/api/late", handler);`, `app.on(method, "/api/late", limit, handler);`]) {
      expect(findCoverageProblems(clientOperations(routes, await gateway(unknown)), classified), unknown).toEqual([]);
    }
    const resolved = await gateway(`const late = new Hono(); late.post("/", handler); app.route("/api/late", late);`);
    expect(findCoverageProblems(clientOperations(routes, resolved), classified)).toEqual([
      `Unclassified route POST /api/late in ${FILE}`, "Stale classification ANY /api/late",
    ]);
  });

  it("keeps one entry for a WebSocket path and never exposes ANY", async () => {
    const registrations = await gateway(`app.get("/ws/feed", upgradeWebSocket(handler)); app.delete("/ws/feed", handler);`);
    expect(methodsOf("/ws/feed", registrations)).toEqual(["DELETE", "WS"]);
    expect(methodsOf("/ws/elsewhere", registrations)).toEqual(["WS"]);
    expect(findCoverageProblems(new Map([["ANY /api/a", [FILE]]]), { "ANY /api/a": { exposed: "terminal.tabs.list" } }))
      .toEqual(["Name the exact method that terminal.tabs.list uses for /api/a"]);
  });
});

describe("Browser Lab", () => {
  it("collects its API and viewer apart from app assets", async () => {
    const root = await fixture({ [FILE]: `
      const base = \`\${gateway}/apps/browser-lab\`;
      const request = (suffix: string) => fetch(\`\${base}/api/\${suffix}\`);
      request("status"); request("control"); open(\`\${base}/viewer/?autoconnect=true\`);
      connect(\`\${path}/apps/browser-lab/viewer/websockify?lab_ticket=\${ticket}\`);
      open(\`\${gateway}/apps/browser-lab/\`); open(\`\${gateway}/apps/\${slug}/api/x\`);` });
    expect(await collectClientRoutes(root)).toEqual([
      "/apps/:p", "/apps/browser-lab/api/control", "/apps/browser-lab/api/status",
      "/apps/browser-lab/viewer/:p", "/apps/browser-lab/viewer/websockify",
    ]);
  });
});
