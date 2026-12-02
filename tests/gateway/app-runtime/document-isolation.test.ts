import { createHmac } from "node:crypto";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Hono } from "hono";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { deriveAppSessionKey, signAppSession } from "../../../packages/gateway/src/app-runtime/app-session.js";
import { invalidateManifestCache } from "../../../packages/gateway/src/app-runtime/manifest-loader.js";
import { ProcessManager } from "../../../packages/gateway/src/app-runtime/process-manager.js";
import { isInertContentType } from "../../../packages/gateway/src/security/document-isolation.js";
import { registerGatewayAccessMiddleware } from "../../../packages/gateway/src/server/access-middleware.js";
import { registerAppRuntimeRoutes } from "../../../packages/gateway/src/server/app-runtime-routes.js";
import { registerFileRoutes } from "../../../packages/gateway/src/server/file-routes.js";
import { registerIconRoutes } from "../../../packages/gateway/src/icon-routes.js";

const TOKEN = "synthetic-runtime-token-for-isolation";
const owner = { authorization: `Bearer ${TOKEN}` };
let home: string;
let app: Hono;
let manager: ProcessManager;
let child: Server;
let childHeaders: Record<string, unknown>;

const cookie = (slug: string) => {
  const now = Math.floor(Date.now() / 1000);
  return `matrix_app_session__${slug}=${signAppSession(deriveAppSessionKey(TOKEN, slug), {
    v: 1, slug, principal: "gateway-owner", scope: "personal", iat: now, exp: now + 600,
  })}`;
};
const proof = (slug: string, key = TOKEN) => ({
  "x-matrix-app-session-only": createHmac("sha256", key).update(`app-session-only:${slug}`).digest("hex"),
});
const get = (path: string, headers: Record<string, string> = {}, method = "GET") =>
  app.request(`http://gateway.test${path}`, { method, headers: { cookie: cookie("notes"), ...headers } });

function expectIsolated(response: Response) {
  const csp = response.headers.get("content-security-policy") ?? "";
  const sandbox = csp.split(/[,;]/).map((part) => part.trim()).filter((part) => part.startsWith("sandbox"));
  expect(sandbox).toEqual(["sandbox allow-scripts allow-forms allow-popups allow-downloads"]);
  expect(response.headers.get("x-content-type-options")).toBe("nosniff");
}
const expectRealOrigin = (response: Response) =>
  expect(response.headers.get("content-security-policy") ?? "").not.toContain("sandbox");

async function write(path: string, body: string) {
  await mkdir(join(home, path, ".."), { recursive: true });
  await writeFile(join(home, path), body);
}

beforeEach(async () => {
  home = await mkdtemp(join(tmpdir(), "document-isolation-"));
  vi.stubEnv("MATRIX_AUTH_TOKEN", TOKEN);
  vi.stubEnv("MATRIX_PREVIEW_RUNTIME", undefined);
  invalidateManifestCache();
  const manifest = { version: "1.0.0", runtimeVersion: "^1.0.0" };
  await write("apps/notes/matrix.json", JSON.stringify({ ...manifest, name: "notes", slug: "notes", runtime: "static" }));
  for (const [name, body] of Object.entries({
    "index.html": "<p>notes</p>", "icon.svg": "<svg xmlns='http://www.w3.org/2000/svg'/>", "feed.xml": "<x/>",
    "page.xhtml": "<html/>", "app.js": "1", "style.css": "a{}", "assets/page.html": "<p>asset</p>", "assets/app.js": "1",
  })) await write(`apps/notes/${name}`, body);
  await write("apps/server/matrix.json", JSON.stringify({
    ...manifest, name: "server", slug: "server", runtime: "node", build: { command: "true", output: "dist" },
    serve: { start: "node server.js", healthCheck: "/", startTimeout: 5, idleShutdown: 60 },
  }));
  child = createServer((req, res) => {
    childHeaders = req.headers;
    if (req.headers["if-none-match"]) { res.writeHead(304).end(); return; }
    const type = new URL(req.url ?? "/", "http://child").searchParams.get("type");
    res.writeHead(200, {
      ...(type === "none" ? {} : { "content-type": type ?? "text/html" }), "service-worker-allowed": "/",
      "cache-control": "public, max-age=31536000", "content-security-policy": "default-src *",
    }).end("<p>server</p>");
  });
  await new Promise<void>((resolve) => child.listen(0, "127.0.0.1", resolve));
  vi.spyOn(ProcessManager.prototype, "ensureRunning").mockResolvedValue({ port: (child.address() as AddressInfo).port } as never);

  app = new Hono();
  registerGatewayAccessMiddleware(app, {
    resolveAllowedOrigin: () => undefined, devAppAuthBypass: false, authToken: TOKEN, auth: {},
  });
  registerFileRoutes(app, { homePath: home });
  registerIconRoutes(app, home);
  manager = registerAppRuntimeRoutes(app, {
    homePath: home, appSessionMasterSecret: TOKEN, devAppAuthBypass: false, publicHost: "gateway.test", onAppError: () => {},
  });
});

afterEach(async () => {
  await manager.shutdownAll();
  await new Promise((resolve) => child.close(resolve));
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
  await rm(home, { recursive: true, force: true });
});

describe("app documents loaded with owner authority", () => {
  it.each([
    "/apps/notes/", "/apps/notes", "/apps/notes/index.html", "/apps/notes/%69ndex.html", "/apps/notes/missing/route",
    "/apps/notes/icon.svg", "/apps/notes/feed.xml", "/apps/notes/assets/page.html",
  ])("isolates %s for GET and HEAD", async (path) => {
    for (const method of ["GET", "HEAD"]) expectIsolated(await get(path, owner, method));
  });

  it("isolates the page when a proxy names the owner, and when no runtime credential protects the API", async () => {
    const platformProof = createHmac("sha256", TOKEN).update("owner").digest("hex");
    expectIsolated(await get("/apps/notes/", { ...owner, "x-platform-user-id": "owner", "x-platform-verified": platformProof }));
    expectIsolated(await get("/apps/notes/", { "x-forwarded-for": "127.0.0.1" }));
    vi.stubEnv("MATRIX_AUTH_TOKEN", "");
    expectIsolated(await get("/apps/notes/"));
  });

  it("ignores a proof that is forged or belongs to another app", async () => {
    expectIsolated(await get("/apps/notes/", { ...owner, ...proof("notes", "other-key") }));
    expectIsolated(await get("/apps/notes/", { ...owner, ...proof("server") }));
  });

  it("isolates error pages and never revives a stored document", async () => {
    expectIsolated(await app.request("http://gateway.test/apps/notes/", { headers: { ...owner, accept: "text/html" } }));
    const etag = (await get("/apps/notes/")).headers.get("etag")!;
    const revalidated = await get("/apps/notes/", { ...owner, "if-none-match": etag });
    expect(revalidated.status).toBe(200);
    expect(revalidated.headers.get("cache-control")).toBe("private, no-store");
    expectIsolated(revalidated);
  });

  it.each(["", "?type=application/xhtml%2Bxml", "?type=none", "?type=text/plain,text/html"])(
    "isolates node app documents whatever headers the app sends (%s)", async (query) => {
      const response = await get(`/apps/server/${query}`, { ...owner, cookie: cookie("server"), "if-none-match": "x" });
      expect(response.status).toBe(200);
      expectIsolated(response);
      expect(response.headers.get("cache-control")).toBe("private, no-store");
      expect(response.headers.get("service-worker-allowed")).toBeNull();
    });

  it("leaves scripts and styles alone", async () => {
    for (const path of ["app.js", "style.css", "assets/app.js"]) {
      const response = await get(`/apps/notes/${path}`, owner);
      expect(response.status).toBe(200);
      expectRealOrigin(response);
    }
  });
});

describe("app documents loaded with only an app session", () => {
  it("keeps the real origin for a direct connection and a proven app session", async () => {
    expectRealOrigin(await get("/apps/notes/"));
    expectRealOrigin(await get("/apps/notes/", { ...owner, "x-forwarded-host": "app.test", ...proof("notes") }));
    const server = await get("/apps/server/", { ...owner, ...proof("server"), cookie: cookie("server") });
    expectRealOrigin(server);
    expect(server.headers.get("cache-control")).toBe("private, no-store");
    expect(childHeaders).not.toHaveProperty("x-matrix-app-session-only");
  });

  it("retires service workers in every mode", async () => {
    for (const headers of [{}, owner]) {
      const response = await get("/apps/notes/app.js", { ...headers, "service-worker": "script" });
      expect(response.headers.get("content-type")).toContain("text/javascript");
      expect(await response.text()).toContain("registration.unregister()");
    }
  });
});

describe("owner files", () => {
  it.each([
    "/files/apps/notes/index.html", "/files/apps/notes/icon.svg", "/files/apps/notes/index%2Ehtml",
    "/api/files/blob?path=apps/notes/index.html", "/api/files/media?path=apps/notes/icon.svg",
  ])("always isolates %s", async (path) => {
    expectIsolated(await get(path, owner));
    expectIsolated(await get(path, { ...owner, ...proof("notes") }));
  });

  it("isolates icons served without a login and range responses", async () => {
    await write("system/icons/custom.svg", "<svg xmlns='http://www.w3.org/2000/svg'/>");
    expectIsolated(await get("/icons/custom.svg"));
    expectIsolated(await get("/files/system/icons/custom.svg"));
    const range = await get("/api/files/media?path=apps/notes/index.html", { ...owner, range: "bytes=0-3" });
    expect(range.status).toBe(206);
    expectIsolated(range);
  });

  it("serves unknown markup extensions as inert text", async () => {
    const response = await get("/files/apps/notes/page.xhtml", owner);
    expect(isInertContentType(response.headers.get("content-type"))).toBe(true);
    expect(response.headers.get("x-content-type-options")).toBe("nosniff");
  });
});
