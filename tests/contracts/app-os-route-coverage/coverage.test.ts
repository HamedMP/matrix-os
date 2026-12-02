import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { APP_OS_OPERATIONS } from "@matrix-os/contracts/app-os";
import { ROUTE_CLASSIFICATION } from "./classification.js";
import { collectClientRouteFiles, collectClientRoutes, findCoverageProblems } from "./collect.js";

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
  it("classifies every gateway route first-party clients use", async () => {
    const routes = await collectClientRouteFiles(REPOSITORY);
    // At least one route per client tree: a tree that stops being read must not pass quietly.
    const trees = ["shell/src/", "desktop/src/", "apps/mobile/", "packages/ui/src/"];
    const files = [...routes.values()].flat();
    for (const tree of trees) expect(files.some((file) => file.startsWith(tree)), tree).toBe(true);
    expect(findCoverageProblems(routes, ROUTE_CLASSIFICATION)).toEqual([]);
  }, 60_000);

  it("exposes every gateway operation through at least one classified route", () => {
    const exposed = new Set(Object.values(ROUTE_CLASSIFICATION).flatMap((entry) => "exposed" in entry ? [entry.exposed] : []));
    const gateway = Object.entries(APP_OS_OPERATIONS).filter(([, { target }]) => target === "gateway").map(([name]) => name);
    expect([...exposed].sort()).toEqual(gateway.sort());
  });
});
