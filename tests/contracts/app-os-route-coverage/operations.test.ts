import { Hono } from "hono";
import { describe, expect, it } from "vitest";
import { collectClientRoutes, collectClients, findCoverageProblems } from "./collect.js";
import { SERVER, fixture, serverSource } from "./fixture.js";
import { collectGatewayRegistrations, isRegistered, type Registrations } from "./gateway-routes.js";
import { findNonGatewayProblems, findUnservedRoutes } from "./non-gateway.js";
import { clientOperations, methodsOf } from "./operations.js";

const gateway = async (source: string, files: Record<string, string> = {}): Promise<Registrations> =>
  collectGatewayRegistrations(await fixture({ [SERVER]: serverSource(source), ...files }));
const FILE = "shell/src/a.ts";

describe("methods of a client route", () => {
  it("registers only the action names from a literal tuple loop", async () => {
    const registrations = await gateway(`
      for (const [action, archived] of [["archive", true], ["unarchive", false]] as const) {
        app.post("/api/tasks/:id/" + action, handler);
      }
      app.get("/api/tasks/:id/activity", handler);`);
    expect(methodsOf("/api/tasks/:p/activity", registrations)).toEqual(["GET"]);
    expect(methodsOf("/api/tasks/:p/archive", registrations)).toEqual(["POST"]);
    expect(methodsOf("/api/tasks/:p/unarchive", registrations)).toEqual(["POST"]);
  });

  it("reads a closing rest parameter as every further segment", async () => {
    const { Hono } = await import("hono");
    const real = new Hono().delete("/api/grants/:target{.+}", (c) => c.text("ok"));
    for (const path of ["/api/grants/a", "/api/grants/a/b", "/api/grants/a/b/c"]) expect((await real.request(path, { method: "DELETE" })).status, path).toBe(200);
    const registrations = await gateway(`app.delete("/api/grants/:target{.+}", handler);`);
    expect(methodsOf("/api/grants/:p/:p", registrations)).toEqual(["DELETE"]);
    expect(methodsOf("/api/grants/:p", registrations)).toEqual(["DELETE"]);
    expect((await real.request("/api/grants", { method: "DELETE" })).status).toBe(404);
    expect(methodsOf("/api/grants", registrations)).toEqual(["ANY"]);
  });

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

  it("uses the most exact pattern of each method, and still sees what a less exact one serves", async () => {
    const registrations = await gateway(`
      app.get("/api/reports/latest", handler); app.post("/api/reports/*", handler); app.get("/api/reports/*", handler);
      app.post("/api/words/one", handler); app.put("/api/words/two", handler); app.get("/files/*", handler);`);
    expect(["/api/reports/latest", "/api/words/:p", "/files/:p"].map((route) => methodsOf(route, registrations)))
      .toEqual([["GET", "POST"], ["POST", "PUT"], ["GET"]]);
    const operations = clientOperations(new Map([["/api/reports/latest", [FILE]]]), registrations);
    expect(findCoverageProblems(operations, { "GET /api/reports/latest": { planned: 5 } })).toEqual([`Unclassified route POST /api/reports/latest in ${FILE}`]);
  });

  it("inherits a method from the parameter route that serves it, only when a client uses that route too", async () => {
    const registrations = await gateway(`
      app.get("/api/chats/search", handler); app.get("/api/chats/:id", handler); app.delete("/api/chats/:id", handler);`);
    const search: [string, string[]] = ["/api/chats/search", [FILE]];
    expect([...clientOperations(new Map([search, ["/api/chats/:p", [FILE]]]), registrations).keys()])
      .toEqual(["GET /api/chats/search", "DELETE /api/chats/:p", "GET /api/chats/:p"]);
    expect([...clientOperations(new Map([search]), registrations).keys()]).toEqual(["DELETE /api/chats/search", "GET /api/chats/search"]);
    // A word without a pattern of its own keeps its entries: they can be stricter than those of the parameter.
    expect([...clientOperations(new Map([["/api/chats/known", [FILE]], ["/api/chats/:p", [FILE]]]), registrations).keys()])
      .toEqual(["DELETE /api/chats/known", "GET /api/chats/known", "DELETE /api/chats/:p", "GET /api/chats/:p"]);
  });

  it("reads options(), also on a chained router", async () => {
    const registrations = await gateway(`
      app.options("/api/direct", handler); app.route("/api/chained", new Hono().options("/a", handler).get("/b", handler));`);
    expect(["/api/direct", "/api/chained/a", "/api/chained/b"].map((route) => methodsOf(route, registrations))).toEqual([["OPTIONS"], ["OPTIONS"], ["GET"]]);
    expect([...registrations.unresolvedMounts]).toEqual([]);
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
    expect(findCoverageProblems(new Map([["ANY /api/a", [FILE]]]), { "ANY /api/a": { exposed: "terminal.tabs.list" } }))
      .toEqual(["Name the exact method that terminal.tabs.list uses for /api/a"]);
  });
});

describe("who serves a route", () => {
  it("takes a socket only from an upgrade, in any form of registration", async () => {
    const registrations = await gateway(`
      const PATH = "/ws/app-os"; const named = upgradeWebSocket(events); const create = (hub: Hub) => hub.upgradeWebSocket(events);
      app.get("/ws/inline", upgradeWebSocket(events)); app.get("/ws/guarded", guard, upgradeWebSocket(events), after);
      app.get(PATH, async (c, next) => { if (!ok(c)) return c.json({}, 401); return upgradeWebSocket(() => events(c))(c, next); });
      app.get("/ws/named", named); app.get("/ws/created", create(hub));
      function register(options: Options) { options.app.get("/ws/registered", options.upgradeWebSocket(events)); }
      register({ app, upgradeWebSocket });
      const optional = ready && create(hub); app.get("/ws/optional", guard, optional ?? refuse);
      app.get("/ws/chosen", ready ? (c) => c.json({}, 503) : upgradeWebSocket(events));
      app.get("/ws/plain", handler); app.get("/ws/old", (c) => c.json({}, 426)); app.all("/ws/*", handler);
      app.get("/ws/unused", (c) => c.json(describe({ upgradeWebSocket })));`);
    const served = ["inline", "guarded", "app-os", "named", "created", "registered", "optional", "chosen"].map((name) => `/ws/${name}`);
    const unserved = ["plain", "old", "unused", "missing"].map((name) => `/ws/${name}`);
    expect([...served, ...unserved].filter((route) => methodsOf(route, registrations).includes("WS"))).toEqual(served);
    expect(findUnservedRoutes(new Map([...served, ...unserved].map((route) => [route, [FILE]])), registrations))
      .toEqual(unserved.map((route) => `No gateway WebSocket upgrade serves ${route} in ${FILE}`));
  });

  it("does not give the gateway a path it only refuses", async () => {
    const refusing = `app.on(["POST"], "/api/people/*", bodyLimit({ maxSize: 1 })); app.all("/api/people/*", (c) => c.json({}, 503));`;
    const routes = new Map([["/api/people/inbox", [FILE]]]);
    const listed = { "/api/people/inbox": "Platform" };
    const platform = await gateway(refusing);
    expect(findNonGatewayProblems(routes, platform, listed)).toEqual([]);
    expect(findUnservedRoutes(routes, platform)).toEqual([`No gateway handler serves /api/people/inbox in ${FILE}`]);
    const both = await gateway(`${refusing} app.get("/api/people/inbox", handler);`);
    expect(findNonGatewayProblems(routes, both, listed)).toEqual(["The gateway registers /api/people/inbox: classify it instead"]);
    expect(findUnservedRoutes(routes, both)).toEqual([]);
  });
});

describe("mount chain", () => {
  it("counts only routers that reach the served root, and reports the ones it cannot follow", async () => {
    const registrations = await gateway(`
      import { createLive } from "./routers.js"; import { wiring } from "./wiring.js";
      app.route("/api/live", createLive()); wiring.register({ app }); registerAll({ ...options, app }); load(name).get("/api/unknown/:id", handler);
      function registerAll(options: Options) { registerOne({ ...options, extra }); }
      function registerOne(options: Options) { const { app } = options; app.get("/api/spread", handler); }
      function registerNever(app: Hono) { app.get("/api/never", handler); }`, {
      "packages/gateway/src/wiring.ts": `export const wiring = make({ register(input: { app: Hono }) { input.app.get("/api/wired", handler); } });`,
      "packages/gateway/src/routers.ts": `
        export function createLive() { const routes = new Hono(); routes.get("/a", handler); return routes; }
        export function createLost() { const routes = new Hono(); routes.get("/apps/:appId", handler); routes.get("/api/lost", handler); return routes; }
        const parent = new Hono(); parent.route("/api/orphan", createLive());
        const other = new Hono(); other.get("/api/other-server", handler); serve({ fetch: other.fetch });`,
    });
    const routes = ["/api/live/a", "/api/wired", "/api/spread", "/apps/:p", "/api/lost", "/api/orphan/a", "/api/other-server", "/api/never", "/api/unknown/:p"];
    expect(routes.filter((route) => isRegistered(route, registrations))).toEqual(["/api/live/a", "/api/wired", "/api/spread"]);
    expect([...registrations.unresolvedMounts]).toEqual(["/api/unknown/:id"]);
    expect(findUnservedRoutes(new Map(routes.map((route) => [route, [FILE]])), registrations)).toEqual(
      ["/apps/:p", "/api/lost", "/api/orphan/a", "/api/other-server", "/api/never"].map((route) => `No gateway handler serves ${route} in ${FILE}`));
  });
});

describe("routes opened as a WebSocket", () => {
  it("requires an upgrade for them, whatever the path looks like", async () => {
    const root = await fixture({ [FILE]: `new WebSocket(\`\${origin}/api/canvases/\${id}/ws\`); fetch("/api/canvases");` });
    const { files, sockets } = await collectClients(root);
    const list = `app.get("/api/canvases", handler);`;
    const plain = await gateway(`${list} app.get("/api/canvases/:id/ws", handler);`);
    const upgrade = await gateway(`${list} app.get("/api/canvases/:id/ws", upgradeWebSocket(events));`);
    expect(findUnservedRoutes(files, plain, sockets)).toEqual([`No gateway WebSocket upgrade serves /api/canvases/:p/ws in ${FILE}`]);
    expect(findUnservedRoutes(files, upgrade, sockets)).toEqual([]);
    expect([...clientOperations(files, upgrade, sockets).keys()]).toEqual(["GET /api/canvases", "WS /api/canvases/:p/ws"]);
  });

  it("recognizes constructors, URL builders, protocol changes and native clients", async () => {
    const root = await fixture({
      "shell/src/a.ts": `
        import { buildAuthenticatedWebSocketUrl } from "@/lib/websocket-auth";
        const named = \`\${origin}/api/named\`; new WebSocket(named); void buildAuthenticatedWebSocketUrl("/api/built", query).then(open);
        new WebSocket("wss://app.matrix-os.com/api/absolute"); fetch("/api/plain"); fetch("/api/auth/ws-token");`,
      "desktop/src/a.ts": `
        function open(id: string) {
          const url = new URL(\`/api/protocol/\${id}\`, origin); url.protocol = url.protocol === "https:" ? "wss:" : "ws:"; create(url.toString());
          const other = new URL("/api/plain-url", origin); fetch(other);
        }
        export function buildFeedWsUrl(base: string) { const url = \`\${base}/api/function\`; return slot ? \`\${url}?slot=\${slot}\` : url; }
        const base = host.replace(/^http/, "ws"); connect(\`\${base}/api/replaced\`);`,
      "apps/mobile/lib/a.ts": `
        class Client {
          get feedWsUrl() { return this.withQuery(\`\${this.wsBaseUrl}/api/getter\`); }
          open() { const Native = WebSocket as unknown as Constructor; return new Native(\`\${this.url}/api/native\`, [], headers); }
        }
        new NativeWebSocket(new URL("/api/joined", origin).href);`,
    });
    const { files, sockets } = await collectClients(root);
    expect([...sockets].sort()).toEqual(["absolute", "built", "function", "getter", "joined", "named", "native", "protocol/:p", "replaced"].map((name) => `/api/${name}`));
    expect([...files.keys()].filter((route) => !sockets.has(route))).toEqual(["/api/auth/ws-token", "/api/plain", "/api/plain-url"]);
  });
});

describe("closing slash", () => {
  it("keeps a path that is requested and drops one that is compared with", async () => {
    const root = await fixture({ [FILE]: `
      const NAMED = "/api/named/"; const PREFIX = "/api/no-prefix/"; const helper = (id: string) => \`/api/helper/\${id}/\`;
      fetch("/api/literal/"); fetch(\`\${gateway}/api/template/\${id}/?x=1\`); fetch(new URL("/api/url/", gateway)); fetch(NAMED);
      get(helper(id)); get(open ? "/api/branch/" : "/api/other/"); fetch("/api/" ); post({ url: "/api/in-object/" });
      path.startsWith("/api/no-starts/"); path.startsWith(PREFIX); path.replace("/api/no-replace/", "/"); path.split("/api/no-split/");
      path.slice("/api/no-slice/".length); path === "/api/no-equal/"; path.indexOf("/api/no-index/"); ["/api/no-list/"].some(matches);` });
    expect(await collectClientRoutes(root)).toEqual([
      "/api/branch/", "/api/helper/:p/", "/api/in-object/", "/api/literal/", "/api/named/", "/api/other/", "/api/template/:p/", "/api/url/",
    ]);
  });

  it("serves exactly the paths that the installed Hono serves", async () => {
    const registrations = await gateway(`
      const child = new Hono(); child.get("/", handler); child.get("/slash/", handler); child.get("/plain", handler);
      app.route("/api/reports", child); app.route("/api/closed/", child); app.get("/api/items/:id", handler); app.get("/api/tree/*", handler);
      const inner = new Hono(); const outer = new Hono(); inner.get("/", handler); outer.route("/", inner); outer.route("/in", inner); app.route("/api/nested", outer);`);
    // The same registrations in a real app.
    const app = new Hono(); const child = new Hono(); const inner = new Hono(); const outer = new Hono();
    child.get("/", (c) => c.text("")); child.get("/slash/", (c) => c.text("")); child.get("/plain", (c) => c.text(""));
    app.route("/api/reports", child); app.route("/api/closed/", child);
    app.get("/api/items/:id", (c) => c.text("")); app.get("/api/tree/*", (c) => c.text(""));
    inner.get("/", (c) => c.text("")); outer.route("/", inner); outer.route("/in", inner); app.route("/api/nested", outer);
    const paths = ["reports", "reports/slash", "reports/plain", "closed", "closed/plain", "items", "items/1", "tree", "tree/a", "nested", "nested/in"]
      .flatMap((path) => [`/api/${path}`, `/api/${path}/`]);
    const real = await Promise.all(paths.map(async (path) => (await app.request(path)).status === 200));
    expect(paths.filter((path) => isRegistered(path, registrations))).toEqual(paths.filter((_, index) => real[index]));
    // Some pairs differ only in the closing slash, in both directions.
    expect(real.slice(0, 4)).toEqual([true, false, false, true]);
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
