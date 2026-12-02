import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { afterEach, beforeAll, describe, expect, it } from "vitest";
import { APP_OS_OPERATIONS } from "@matrix-os/contracts/app-os";
import { ROUTE_CLASSIFICATION } from "./classification.js";
import { collectClientRouteFiles, collectClientRoutes, findCoverageProblems } from "./collect.js";
import {
  NON_GATEWAY_PATHS, collectGatewayRegistrations, findNonGatewayProblems, isRegistered, onlyGatewayRoutes, type Registrations,
} from "./non-gateway.js";

const REPOSITORY = resolve(import.meta.dirname, "../../..");
const temporary: string[] = [];

async function fixture(files: Record<string, string>): Promise<string> {
  const root = await mkdtemp(join(tmpdir(), "app-os-routes-"));
  temporary.push(root);
  for (const [path, source] of Object.entries(files)) {
    await mkdir(dirname(join(root, path)), { recursive: true });
    await writeFile(join(root, path), source);
  }
  return root;
}
afterEach(async () => {
  await Promise.all(temporary.splice(0).map((root) => rm(root, { recursive: true, force: true })));
});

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

  it("stops at recursive helpers", async () => {
    const root = await fixture({ "shell/src/a.ts": `
      function loop(path: string): string { return done ? path : loop(\`\${path}/x\`); }
      fetch(loop("/api/loop"));` });
    expect(await collectClientRoutes(root)).toContain("/api/loop");
  });

  it("does not follow string methods, object arguments or arguments from another file", async () => {
    // Known limits. A route built only in these ways has to be found in review.
    const root = await fixture({
      "packages/ui/src/a.ts": `
        const path = \`/api/apps/\${id}/readiness\`;
        post(\`\${path.replace(/readiness$/, "share")}/preflight\`);
        const send = ({ path }: { path: string }) => post(\`/api/speech\${path}\`);
        send({ path: "/capabilities" });
        export function members(base: string) { return get(\`\${base}/members\`); }`,
      "shell/src/a.ts": `import { members } from "@matrix-os/ui"; members("/api/teams");`,
    });
    expect(await collectClientRoutes(root)).toEqual(["/api/apps/:p/readiness", "/api/speech", "/api/teams"]);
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

  it("finds paths the gateway registers, directly, by constant and under a mount", async () => {
    const root = await fixture({
      "packages/contracts/src/paths.ts": `export const FILES_PATH = "/api/app-files";`,
      "packages/gateway/src/a.ts": `
        import { FILES_PATH } from "@matrix-os/contracts/paths";
        app.get("/api/chats/:chatId", handler); app.post(FILES_PATH, limit, handler);
        app.route("/api/pairing", routes); app.route("/api/messages", await createMessages({ db })); app.all("/api/proxy/*", handler);
        app.use("/api/guarded", guard); app.get("/:id", handler); cache.get("/api/cached");`,
      "packages/gateway/src/b.ts": `routes.post("/pair", handler);`,
      "packages/gateway/src/messages.ts": `export function createMessages() { return new Hono().get("/accounts/setup", handler); }`,
      "packages/gateway/src/a.test.ts": `app.get("/api/only-in-test", handler);`,
    });
    const registrations = await collectGatewayRegistrations(root);
    const registered = ["/api/chats/:p", "/api/app-files", "/api/pairing/pair", "/api/messages/accounts/setup", "/api/proxy/any/path"];
    const absent = ["/api/chats", "/api/guarded", "/api/cached", "/api/only-in-test", "/api/pairing/no/pair", "/api/pairing/accounts/setup"];
    expect([...registered, ...absent].filter((route) => isRegistered(route, registrations))).toEqual(registered);
  });

  it("fails non-gateway entries that are unused, registered by the gateway or without a reason", () => {
    const routes = new Map(["/api/ours", "/api/both", "/api/bare"].map((route): [string, string[]] => [route, ["shell/src/a.ts"]]));
    const registrations = new Set(["/api/both"]);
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
  let collected: Map<string, string[]>;
  let registrations: Registrations;
  beforeAll(async () => {
    collected = await collectClientRouteFiles(REPOSITORY);
    registrations = await collectGatewayRegistrations(REPOSITORY);
  }, 120_000);

  it("collects the real routes earlier versions missed", () => {
    expect([...onlyGatewayRoutes(collected).keys()]).toEqual(expect.arrayContaining([
      "/api/chats/:p/imports/assets/:p/content", "/api/files/trash/empty", "/health",
    ]));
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
    expect(findNonGatewayProblems(collected, registrations, NON_GATEWAY_PATHS)).toEqual([]);
  });

  it("classifies every gateway route first-party clients use", () => {
    // At least one route per client tree: a tree that stops being read must not pass quietly.
    const trees = ["shell/src/", "desktop/src/", "apps/mobile/", "packages/ui/src/"];
    const files = [...collected.values()].flat();
    for (const tree of trees) expect(files.some((file) => file.startsWith(tree)), tree).toBe(true);
    expect(findCoverageProblems(onlyGatewayRoutes(collected), ROUTE_CLASSIFICATION)).toEqual([]);
  });

  it("exposes every gateway operation through at least one classified route", () => {
    const exposed = new Set(Object.values(ROUTE_CLASSIFICATION).flatMap((entry) => "exposed" in entry ? [entry.exposed] : []));
    const gateway = Object.entries(APP_OS_OPERATIONS).filter(([, { target }]) => target === "gateway").map(([name]) => name);
    expect([...exposed].sort()).toEqual(gateway.sort());
  });
});
