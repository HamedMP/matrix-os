/**
 * Known limits. The scanner cannot see:
 *
 * Clients
 * - Paths changed by string methods, or whose parts arrive from another file, an object or component props: list them in `recorded.ts`.
 * - The HTTP method of a request. Every method the gateway serves on the path needs an entry.
 * - Code outside the four client trees and the contracts' client modules, such as default apps and the Browser Lab viewer page.
 * - A single asset or app under `/files`, `/icons`, `/system-icons`, `/modules` or `/apps`: each tree is one route, except Browser Lab's endpoints.
 * - A socket whose address reaches its constructor through another file or an object, and has no name, scheme or protocol
 *   change that says WebSocket. Only `/ws` paths and `websockify` are sockets by path alone.
 * - Plain requests to a path that is also opened as a socket: it keeps `WS` and its other named methods, not GET or ANY.
 *
 * Gateway
 * - Conditions around a registration or mount: code that may not run counts as mounted.
 * - Methods that take a router are matched to calls by name, when their type names `Hono`.
 * - Named functions only passed as values, never called by name: their routes count as not mounted.
 * - Routers behind `instanceof`, optional wiring or dynamic imports: reported as undetermined, and classified as ANY.
 * - Hono's `basePath()` and `mount()`, optional parameters, wildcards before the last segment, and parameter patterns other than a closing `:rest{.+}`.
 * - Registration order, and middleware that answers instead of the handler.
 */
import { beforeAll, describe, expect, it } from "vitest";
import { APP_OS_OPERATIONS } from "@matrix-os/contracts/app-os";
import { isPublicApiOperationName } from "@matrix-os/contracts/public-api";
import { ROUTE_CLASSIFICATION } from "./classification.js";
import { collectClientRouteFiles, collectClientRoutes, collectClients, findCoverageProblems } from "./collect.js";
import { REPOSITORY, SERVER, fixture, serverSource } from "./fixture.js";
import { collectGatewayRegistrations, isRegistered, type Registrations } from "./gateway-routes.js";
import { clientOperations } from "./operations.js";
import { applyRecords, findImprecisePathProblems, findRecordProblems } from "./recorded.js";
import { NON_GATEWAY_PATHS, findNonGatewayProblems, findUnservedRoutes, onlyGatewayRoutes } from "./non-gateway.js";

describe("client route collection", () => {
  it("normalizes template segments and drops queries", async () => {
    const root = await fixture({ "shell/src/a.ts": `
      fetch(\`\${gateway}/api/chats/\${id}/turns\`);
      fetch(\`\${gateway}/api/chats/\${encodeURIComponent(id)}/turns\`);
      fetch("/api/chats?limit=1");
      fetch(\`/api/files/search\${query}\`);
      fetch(\`/api/files/list\${dir ? \`?path=\${dir}\` : ""}\`);
      new WebSocket(\`\${base}/ws\`);
      fetch(\`\${gateway}/files/\${path}/matrix.json\`);
      fetch("/api/apps/" + slug + "/manifest");
    ` });
    expect(await collectClientRoutes(root)).toEqual([
      "/api/apps/:p/manifest", "/api/chats", "/api/chats/:p/turns", "/api/files/list", "/api/files/search", "/files/:p", "/ws",
    ]);
  });

  it("follows constants and branches, within a file and across modules", async () => {
    const root = await fixture({
      "packages/contracts/src/paths.ts": `export const GRANTS_PATH = "/api/grants";`,
      "desktop/src/a.ts": `
        import { GRANTS_PATH } from "@matrix-os/contracts/paths";
        const ROOT = "/api/terminal/workspaces";
        function go(open: boolean, id: string) {
          const tab = \`\${ROOT}/\${id}/tabs\`;
          call(\`\${tab}/order\`);
          call(\`/api/tasks/\${open ? "open" : "closed"}\`);
          call(\`\${origin}\${GRANTS_PATH}/\${id}\`);
        }`,
    });
    expect(await collectClientRoutes(root)).toEqual([
      "/api/grants", "/api/grants/:p", "/api/tasks/closed", "/api/tasks/open",
      "/api/terminal/workspaces", "/api/terminal/workspaces/:p/tabs", "/api/terminal/workspaces/:p/tabs/order",
    ]);
  });

  it("reads shared client modules, imported path constants and embedded page scripts", async () => {
    const root = await fixture({
      "packages/contracts/src/paths.ts": `export const FILES_PATH = "/api/app-files"; export const UNUSED_PATH = "/api/server-only";`,
      "packages/contracts/src/import-client.ts": `request(\`/api/imports/\${id}\`);`,
      "shell/src/a.ts": `import { FILES_PATH } from "@matrix-os/contracts/paths"; post(FILES_PATH);`,
      "shell/src/b.ts": "export const script = `function go() {\n  post('/api/proxy?url=' + x); post(\"/api/embedded\");\n}`;",
    });
    expect(await collectClientRoutes(root)).toEqual(["/api/app-files", "/api/embedded", "/api/imports/:p", "/api/proxy"]);
  });

  it("reads all four client trees and skips tests, type-only text and other hosts", async () => {
    const call = (name: string) => `fetch("/api/${name}");`;
    const root = await fixture({
      "shell/src/a.tsx": call("one"), "desktop/src/a.ts": call("two"),
      "apps/mobile/lib/a.ts": call("three"), "packages/ui/src/a.ts": call("four"),
      "shell/src/a.test.ts": call("no"), "apps/mobile/__tests__/a.ts": call("no"),
      "apps/mobile/node_modules/x/a.ts": call("no"), "packages/gateway/src/a.ts": call("no"),
      "shell/src/b.ts": `
        // fetch("/api/no")
        type Path = "/api/no";
        const ISSUER = "https://auth.example.com";
        fetch(\`\${ISSUER}/api/no\`); fetch("https://example.com/api/no"); fetch("/relay/api/no");
        if (path.startsWith("/api/") || path.startsWith("/ws/")) go();
        rewrite("/api/:path*");`,
    });
    expect(await collectClientRoutes(root)).toEqual(["/api/four", "/api/one", "/api/three", "/api/two"]);
  });
});

describe("paths built by helpers", () => {
  it("reads a path helper passed directly as a request argument", async () => {
    const root = await fixture({
      "packages/contracts/src/paths.ts": `
        export function assetPath(ref: Ref): string { return \`/api/chats/\${encodeURIComponent(ref.chatId)}/assets/\${ref.id}\`; }
        export const scopePath = (id: string, suffix = "") => \`/api/scopes/\${id}\${suffix}\`;`,
      "desktop/src/a.ts": `
        import { assetPath, scopePath } from "@matrix-os/contracts/paths";
        const local = (id: string) => { const root = "/api/local"; return \`\${root}/\${id}\`; };
        api.getBlob(assetPath(ref), { signal }); api.get(local(id));
        api.get(scopePath(id)); api.get(scopePath(id, "/members"));`,
    });
    expect(await collectClientRoutes(root)).toEqual([
      "/api/chats/:p/assets/:p", "/api/local", "/api/local/:p", "/api/scopes/:p", "/api/scopes/:p/members",
    ]);
  });

  it("follows literal arguments into same-file request helpers", async () => {
    const root = await fixture({
      "shell/src/a.tsx": `
        export function View() {
          async function mutate(path: "/restore" | "/empty") { await fetch(\`\${gateway}/api/trash\${path}\`); }
          const load = useCallback(async (kind: string) => fetch(\`/api/load/\${kind}\`), []);
          void mutate("/empty"); void mutate(open ? "/restore" : "/empty"); void load("all"); void load(kind);
        }`,
      "apps/mobile/lib/a.ts": `
        class Client {
          list() { return this.request("/one"); }
          private request(path: string) { return this.fetch(\`\${this.url}/api/mobile\${path}\`); }
        }`,
      "packages/ui/src/a.ts": `
        function send(base: string) { return post(\`\${base}/preflight\`); }
        send(\`/api/apps/\${id}/share\`);`,
    });
    expect(await collectClientRoutes(root)).toEqual([
      "/api/apps/:p/share", "/api/apps/:p/share/preflight", "/api/load/:p", "/api/load/all", "/api/mobile/one", "/api/trash/empty", "/api/trash/restore",
    ]);
  });

  it("follows each import to its own module when names repeat", async () => {
    const root = await fixture({
      "packages/contracts/src/paths.ts": `export const ROOT = "/api/shared"; export const path = (id: string) => \`/api/shared/\${id}/x\`;`,
      "packages/ui/src/paths.ts": `export const ROOT = "/api/ui"; export { go as path } from "#lib/go";`,
      "packages/ui/src/lib/go.ts": `export const go = (id: string) => \`/api/ui/\${id}/y\`;`,
      "packages/ui/src/index.ts": `export * from "./paths.js";`,
      "shell/src/lib/root.ts": `export const ROOT = "/api/shell";`,
      "shell/src/a.ts": `import { ROOT, path } from "@matrix-os/contracts/paths"; get(\`\${ROOT}/a\`); get(path(id));`,
      "shell/src/b.ts": `import { ROOT } from "@/lib/root"; get(\`\${ROOT}/b\`);`,
      "desktop/src/renderer/src/lib/root.ts": `export const ROOT = "/api/desktop";`,
      "desktop/src/renderer/src/c.ts": `import { ROOT } from "@renderer/lib/root"; get(\`\${ROOT}/c\`);`,
      "apps/mobile/lib/root.ts": `export const ROOT = "/api/mobile";`,
      "apps/mobile/app/d.ts": `import { ROOT as BASE } from "@/lib/root"; import { path } from "@matrix-os/ui"; get(\`\${BASE}/d\`); get(path(id));`,
    });
    expect(await collectClientRoutes(root)).toEqual(expect.arrayContaining([
      "/api/shared/a", "/api/shared/:p/x", "/api/shell/b", "/api/desktop/c", "/api/mobile/d", "/api/ui/:p/y",
    ]));
  });

  it("stops at recursive helpers", async () => {
    const root = await fixture({ "shell/src/a.ts": `
      function loop(path: string): string { return done ? path : loop(\`\${path}/x\`); }
      fetch(loop("/api/loop"));` });
    expect(await collectClientRoutes(root)).toContain("/api/loop");
  });

  it("does not follow string methods, object arguments or arguments from another file", async () => {
    // Known limits. Routes built only in these ways belong in recorded.ts.
    const root = await fixture({
      "packages/ui/src/a.ts": `
        const path = \`/api/apps/\${id}/readiness\`;
        post(path.replace(/readiness$/, "replaced"));
        const send = ({ path }: { path: string }) => post(\`/api/prefix\${path}\`);
        send({ path: "/in-object" });
        export function members(base: string) { return get(\`\${base}/members\`); }`,
      "shell/src/a.ts": `import { members } from "@matrix-os/ui"; members("/api/teams");`,
    });
    expect(await collectClientRoutes(root)).toEqual(["/api/apps/:p/readiness", "/api/prefix", "/api/teams"]);
  });
});

describe("recorded routes", () => {
  const FILE = "packages/ui/src/a.ts";
  const SOURCE = { [FILE]: `const send = ({ path }) => post(\`/api/speech\${path}\`); send({ path: "/capabilities" });` };
  const recorded = [{ route: "/api/speech/capabilities", file: FILE, snippet: 'path: "/capabilities"' }];
  const dropped = [{ path: "/api/speech", file: FILE, covers: ["/api/speech/capabilities"] }];
  const none: Registrations = { paths: new Map(), unresolvedMounts: new Set() };

  it("join the collected routes, replace imprecise paths of their file, and need a classification", async () => {
    const root = await fixture(SOURCE);
    const collected = await collectClientRouteFiles(root);
    expect(await findRecordProblems(root, collected, recorded)).toEqual([]);
    expect(findImprecisePathProblems(collected, none, recorded, dropped)).toEqual([]);
    expect(findCoverageProblems(applyRecords(collected, recorded, dropped), {})).toEqual([`Unclassified route /api/speech/capabilities in ${FILE}`]);
    const elsewhere = new Map([["/api/speech", [FILE, "shell/src/b.ts"]]]);
    expect(applyRecords(elsewhere, recorded, dropped).get("/api/speech")).toEqual(["shell/src/b.ts"]);
  });

  it("fail when the snippet or the file is gone", async () => {
    const root = await fixture({ [FILE]: `send({ path: "/status" });` });
    const gone = { route: "/api/gone", file: "packages/ui/src/gone.ts", snippet: "x" };
    const blank = { route: "/api/blank", file: FILE, snippet: " " };
    expect(await findRecordProblems(root, new Map(), [...recorded, gone, blank])).toEqual([
      `Snippet for recorded route /api/speech/capabilities is not in ${FILE}`,
      "Missing file packages/ui/src/gone.ts for recorded route /api/gone",
      `Snippet for recorded route /api/blank is not in ${FILE}`,
    ]);
  });

  it("fail when the scanner finds the route by itself", async () => {
    const root = await fixture({ ...SOURCE, "shell/src/b.ts": `fetch("/api/speech/capabilities");` });
    expect(await findRecordProblems(root, await collectClientRouteFiles(root), recorded))
      .toEqual(["The scanner finds /api/speech/capabilities by itself: remove the record"]);
  });

  it("fail imprecise paths that are stale, registered or not replaced by a known route", () => {
    const registrations: Registrations = { paths: new Map(["/api/items/:id", "/api/words/one", "/api/*"].map((path) => [path, new Set(["GET"])])), unresolvedMounts: new Set() };
    const collected = new Map(["/api/items/:p", "/api/words/:p"].map((path): [string, string[]] => [path, [FILE]]));
    expect(findImprecisePathProblems(collected, registrations, [], [
      { path: "/api/items/:p", file: FILE, covers: [] },
      { path: "/api/words/:p", file: FILE, covers: ["/api/words/one"] },
      { path: "/api/stale", file: FILE, covers: ["/api/stale/x"] },
    ])).toEqual([
      "The gateway registers /api/items/:p: classify it instead", "No real route replaces /api/items/:p",
      "/api/words/one replaces /api/words/:p but is not collected or recorded",
      `Stale imprecise path /api/stale in ${FILE}`, "/api/stale/x replaces /api/stale but is not collected or recorded",
    ]);
  });
});

describe("gateway boundary", () => {
  it("collects gateway paths outside /api and /ws", async () => {
    const root = await fixture({ "apps/mobile/lib/a.ts": `
      fetch(\`\${this.httpUrl}/health\`); this.fetchGateway("/health"); open(\`\${origin}/apps/\${slug}/\`);
      fetch("/healthy"); fetch("https://example.com/health"); fetch("/billing/status");` });
    expect(await collectClientRoutes(root)).toEqual(["/apps/:p", "/health"]);
  });

  it("skips a path that new URL() joins to another host", async () => {
    const root = await fixture({
      "desktop/src/issuer.ts": `export const ISSUER = "https://auth.example.com";`,
      "desktop/src/a.ts": `
        import { ISSUER } from "./issuer";
        new URL("/api/accounts/authorize", ISSUER); new URL("/api/no", "https://example.com");
        new URL("/api/yes", gateway); new URL("/api/matrix", "https://app.matrix-os.com");`,
    });
    expect(await collectClientRoutes(root)).toEqual(["/api/matrix", "/api/yes"]);
  });

  it("strips computer and runtime slot prefixes", async () => {
    const root = await fixture({ "shell/src/a.ts": `
      fetch(\`\${origin}/vm/\${handle}/api/one\`); fetch(\`\${origin}/vm/\${handle}/~runtime/\${slot}/api/two\`);
      fetch(\`\${origin}/~runtime/\${slot}/api/three/\${id}\`); fetch("https://app.matrix-os.com/vm/alice/~runtime/pr-1/api/four");
      fetch(\`/vm/\${handle}/~runtime/\${slot}/ws/five\`); fetch("https://example.com/vm/alice/~runtime/pr-1/api/no");` });
    expect(await collectClientRoutes(root)).toEqual(["/api/four", "/api/one", "/api/three/:p", "/api/two", "/ws/five"]);
  });

  it("finds paths the gateway registers, directly, by constant and under a mount", async () => {
    const root = await fixture({
      "packages/contracts/src/paths.ts": `export const FILES_PATH = "/api/app-files";`,
      [SERVER]: serverSource(`
        import { FILES_PATH } from "@matrix-os/contracts/paths";
        import { routes } from "./b.js"; import { createMessages } from "./messages.js";
        app.get("/api/chats/:chatId", handler); app.post(FILES_PATH, limit, handler);
        app.route("/api/pairing", routes); app.route("/api/messages", await createMessages({ db })); app.all("/api/proxy/*", handler);
        app.use("/api/guarded", guard); app.get("/:id", handler); cache.get("/api/cached");`),
      "packages/gateway/src/b.ts": `export const routes = new Hono(); routes.post("/pair", handler);`,
      "packages/gateway/src/messages.ts": `export function createMessages() { return new Hono().get("/accounts/setup", handler); }`,
      "packages/gateway/src/a.test.ts": `app.get("/api/only-in-test", handler);`,
    });
    const registrations = await collectGatewayRegistrations(root);
    const registered = ["/api/chats/:p", "/api/app-files", "/api/pairing/pair", "/api/messages/accounts/setup", "/api/proxy/any/path"];
    const absent = ["/api/chats", "/api/guarded", "/api/cached", "/api/only-in-test", "/api/pairing/no/pair", "/api/pairing/accounts/setup"];
    expect([...registered, ...absent].filter((route) => isRegistered(route, registrations))).toEqual(registered);
  });

  it("reads on() with one path or a list, and not event listeners", async () => {
    const root = await fixture({ [SERVER]: serverSource(`
      app.on("HEAD", "/api/head", handler); app.on(["GET", "POST"], ["/api/shares", "/api/shares/:id"], limit, handler);
      socket.on("data", "/api/no", handler);`) });
    const registrations = await collectGatewayRegistrations(root);
    expect(["/api/head", "/api/shares", "/api/shares/:p", "/api/no"].filter((route) => isRegistered(route, registrations)))
      .toEqual(["/api/head", "/api/shares", "/api/shares/:p"]);
  });

  it("gives each router only its own mount, through properties, options and register functions", async () => {
    const root = await fixture({
      [SERVER]: serverSource(`
        import { createSpeech } from "./speech.js"; import { createShell } from "./shell.js"; import { mountShell } from "./mount.js";
        const speech = createSpeech({ env });
        app.route("/api/speech", speech.routes); mountShell({ app, shellRoutes: createShell() });`),
      "packages/gateway/src/speech.ts": `
        export function createSpeech() { const routes = new Hono(); routes.get("/capabilities", handler); return { close, routes }; }`,
      "packages/gateway/src/shell.ts": `
        import { addPanes } from "./panes.js";
        export function createShell() { const app = new Hono(); app.get("/sessions", handler); addPanes(app); return app; }`,
      "packages/gateway/src/panes.ts": `export function addPanes(app: Hono) { app.post("/panes", handler); }`,
      "packages/gateway/src/mount.ts": `
        export function mountShell({ app, shellRoutes }: Options) { app.route("/api/terminal", shellRoutes); }`,
    });
    const registrations = await collectGatewayRegistrations(root);
    const registered = ["/api/speech/capabilities", "/api/terminal/sessions", "/api/terminal/panes"];
    const invented = ["/api/terminal/capabilities", "/api/speech/sessions", "/api/speech/panes"];
    expect([...registered, ...invented].filter((route) => isRegistered(route, registrations))).toEqual(registered);
  });

  it("reports a mount it cannot resolve instead of guessing its routes", async () => {
    const root = await fixture({
      [SERVER]: serverSource(`app.route("/api/plugin", load(name).routes);`),
      "packages/gateway/src/b.ts": `const other = new Hono(); other.get("/status", handler);`,
    });
    const registrations = await collectGatewayRegistrations(root);
    expect(isRegistered("/api/plugin/status", registrations)).toBe(false);
    const routes = new Map([["/api/plugin/status", ["shell/src/a.ts"]], ["/api/plugins", ["shell/src/a.ts"]]]);
    expect(findNonGatewayProblems(routes, registrations, { "/api/plugin/status": "Platform", "/api/plugins": "Platform" }))
      .toEqual(["Cannot tell who serves /api/plugin/status: the router mounted at /api/plugin is not resolved"]);
  });

  it("fails non-gateway entries that are unused, registered by the gateway or without a reason", () => {
    const routes = new Map(["/api/ours", "/api/both", "/api/bare"].map((route): [string, string[]] => [route, ["shell/src/a.ts"]]));
    const registrations = { paths: new Map([["/api/both", new Set(["GET"])]]), unresolvedMounts: new Set<string>() };
    expect(findNonGatewayProblems(routes, registrations, {
      "/api/ours": "Platform", "/api/both": "Platform", "/api/bare": " ", "/api/gone": "Platform",
    })).toEqual([
      "The gateway registers /api/both: classify it instead", "Missing reason for /api/bare", "Stale non-gateway path /api/gone",
    ]);
  });
});

describe("coverage rules", () => {
  it("fails an unclassified route and names the file", () => {
    const routes = new Map([["/api/new", ["shell/src/new.ts"]]]);
    expect(findCoverageProblems(routes, {})).toEqual(["Unclassified route /api/new in shell/src/new.ts"]);
    expect(findCoverageProblems(routes, { "/api/new": { planned: 5 } })).toEqual([]);
  });

  it("fails when nothing was collected", async () => {
    const root = await fixture({ "shell/src/a.ts": "export const nothing = 1;" });
    expect(findCoverageProblems(await collectClientRouteFiles(root), {})).toEqual(["No client routes were collected"]);
  });

  it("fails stale classifications, unknown operations and empty reasons", () => {
    const routes = new Map([["/api/a", ["shell/src/a.ts"]], ["/api/b", ["shell/src/a.ts"]]]);
    expect(findCoverageProblems(routes, {
      "/api/a": { exposed: "terminal.nope" as never },
      "/api/b": { notForApps: " " },
      "/api/gone": { planned: 2 },
    })).toEqual([
      "Unknown operation terminal.nope for /api/a",
      "Missing reason for /api/b",
      "Stale classification /api/gone",
    ]);
  });
});

describe("App OS route coverage", () => {
  let scanned: Map<string, string[]>;
  let collected: Map<string, string[]>;
  let registrations: Registrations;
  let operations: Map<string, string[]>;
  let sockets: Set<string>;
  beforeAll(async () => {
    ({ files: scanned, sockets } = await collectClients(REPOSITORY));
    collected = applyRecords(scanned);
    registrations = await collectGatewayRegistrations(REPOSITORY);
    operations = clientOperations(onlyGatewayRoutes(collected), registrations, sockets);
  }, 120_000);

  it("collects the real routes earlier versions missed", () => {
    expect([...onlyGatewayRoutes(collected).keys()]).toEqual(expect.arrayContaining([
      "/api/chats/:p/imports/assets/:p/content", "/api/files/trash/empty", "/health",
      // Built in request objects and with replace(): see recorded.ts
      "/api/speech/capabilities", "/api/speech/transcriptions/:p", "/api/collaboration/apps/:p/share/preflight",
    ]));
  });

  it("keeps only recorded routes and imprecise paths that still hold", async () => {
    expect(await findRecordProblems(REPOSITORY, scanned)).toEqual([]);
    expect(findImprecisePathProblems(scanned, registrations)).toEqual([]);
  });

  it("joins gateway routes only with the mounts of their own router", () => {
    const real = ["/api/speech/capabilities", "/api/chats/:p/shares/:p", "/api/terminal/workspaces", "/api/settings/theme"];
    const invented = ["/api/terminal/capabilities", "/api/speech/workspaces", "/api/settings/capabilities"];
    expect([...real, ...invented].filter((route) => isRegistered(route, registrations))).toEqual(real);
    // No code calls the function that registers these, and the integrations' own /apps/:appId is not at the root.
    expect(isRegistered("/api/terminal/pty-sessions", registrations)).toBe(false);
    expect(operations.has("GET /apps/:p")).toBe(false);
    // Office documents pass through an `instanceof` check and the company brain through optional wiring.
    expect([...registrations.unresolvedMounts].sort()).toEqual(["/api/company-brain", "/api/office"]);
  });

  it("leaves out paths the gateway does not serve and keeps paths it shares with the platform", () => {
    const routes = onlyGatewayRoutes(collected);
    const named = ["/api/accounts/authorize", "/api/auth/computers", "/api/integrations", "/api/mcp-servers"];
    expect(named.filter((route) => routes.has(route))).toEqual(["/api/integrations", "/api/mcp-servers"]);
  });

  it("lists as non-gateway only paths clients use and the gateway does not register", () => {
    // Known registrations: a reader that finds nothing must not pass quietly.
    const known = ["/api/chats", "/api/integrations/connect", "/api/system/private-network/machines", "/api/bridge/files", "/health"];
    expect(known.filter((route) => isRegistered(route, registrations))).toEqual(known);
    expect(findNonGatewayProblems(collected, registrations, NON_GATEWAY_PATHS, sockets)).toEqual([]);
  });

  it("finds a gateway handler for every other route, and an upgrade for every socket", () => {
    const routes = onlyGatewayRoutes(collected);
    expect(findUnservedRoutes(routes, registrations, sockets)).toEqual([]);
    // Found by how clients open them. A reader that finds nothing must not pass quietly.
    expect([...sockets]).toEqual(expect.arrayContaining(["/ws", "/ws/agents/stream", "/ws/coding-agents/thread/:p", "/ws/terminal/herdr", "/ws/terminal/tab"]));
    // The terminal's socket stops being an upgrade while clients still open it.
    const path = "/ws/terminal/tab";
    expect(routes.has(path)).toBe(true);
    const plain: Registrations = { ...registrations, paths: new Map([...registrations.paths, [path, new Set(["GET"])]]) };
    expect(findUnservedRoutes(routes, plain, sockets)).toEqual([expect.stringContaining(`No gateway WebSocket upgrade serves ${path} in `)]);
    expect(findCoverageProblems(clientOperations(routes, plain, sockets), ROUTE_CLASSIFICATION)).toContain(`Stale classification WS ${path}`);
  });

  it("separates the methods of one path", () => {
    const of = (path: string) => [...operations.keys()].filter((key) => key.endsWith(` ${path}`));
    expect(of("/api/chats/:p")).toEqual(["DELETE /api/chats/:p", "GET /api/chats/:p"]);
    expect(of("/api/chats/:p/shares")).toEqual(["DELETE", "GET", "POST"].map((method) => `${method} /api/chats/:p/shares`));
    expect(ROUTE_CLASSIFICATION["GET /api/terminal/workspaces"]).toEqual({ exposed: "terminal.tabs.list" });
    expect(ROUTE_CLASSIFICATION["POST /api/terminal/workspaces/ensure"]).toEqual({ planned: 3 });
  });

  it("names every Browser Lab endpoint its clients use", () => {
    // ANY is the gateway's catch-all for Browser Lab files, which also matches its other paths.
    const lab = [...operations.keys()].filter((key) => key.includes(" /apps/browser-lab/") && !key.startsWith("ANY "));
    expect(lab.sort()).toEqual([
      "GET /apps/browser-lab/api/browser-status", "GET /apps/browser-lab/api/status", "GET /apps/browser-lab/api/viewer-session",
      "GET /apps/browser-lab/viewer/:p", "POST /apps/browser-lab/api/browser-automation", "POST /apps/browser-lab/api/browser-control",
      "POST /apps/browser-lab/api/browser-session", "POST /apps/browser-lab/api/control", "WS /apps/browser-lab/viewer/websockify",
    ]);
    // Gateway endpoints of another app would disappear into /apps/:p.
    const named = [...registrations.paths.keys()].filter((path) => /^\/apps\/[^:*]/.test(path));
    expect(named.length).toBeGreaterThan(0);
    expect(named.filter((path) => !path.startsWith("/apps/browser-lab/"))).toEqual([]);
  });

  it("classifies every method of every gateway route first-party clients use", () => {
    // At least one route per client tree: a tree that stops being read must not pass quietly.
    const trees = ["shell/src/", "desktop/src/", "apps/mobile/", "packages/ui/src/"];
    const files = [...collected.values()].flat();
    for (const tree of trees) expect(files.some((file) => file.startsWith(tree)), tree).toBe(true);
    expect(findCoverageProblems(operations, ROUTE_CLASSIFICATION)).toEqual([]);
  });

  it("exposes every gateway operation through at least one classified route", () => {
    const exposed = new Set(Object.values(ROUTE_CLASSIFICATION).flatMap((entry) => "exposed" in entry ? [entry.exposed] : []));
    const gateway = Object.entries(APP_OS_OPERATIONS).filter(([, { target }]) => target === "gateway").map(([name]) => name);
    // `permissions.request` only answers from the app's own approvals, so no client route stands behind it.
    // Operations bound to the public API (spec 2773) without a legacy route are exposed through `/api/v1/<operation>`.
    expect([...exposed].sort()).toEqual(gateway.filter((name) => name !== "permissions.request"
      && (exposed.has(name as never) || !isPublicApiOperationName(name))).sort());
  });
});
