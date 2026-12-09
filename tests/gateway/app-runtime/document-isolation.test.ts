import { createHmac } from "node:crypto";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Hono } from "hono";
import { SignJWT } from "jose";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { deriveAppSessionKey, signAppSession } from "../../../packages/gateway/src/app-runtime/app-session.js";
import { invalidateManifestCache } from "../../../packages/gateway/src/app-runtime/manifest-loader.js";
import { ProcessManager } from "../../../packages/gateway/src/app-runtime/process-manager.js";
import { isInertContentType } from "../../../packages/gateway/src/security/document-isolation.js";
import { registerGatewayAccessMiddleware } from "../../../packages/gateway/src/server/access-middleware.js";
import { registerAppRuntimeRoutes } from "../../../packages/gateway/src/server/app-runtime-routes.js";
import { registerFileRoutes } from "../../../packages/gateway/src/server/file-routes.js";
import { registerHomeUtilityRoutes } from "../../../packages/gateway/src/server/home-utility-routes.js";
import { registerIconRoutes } from "../../../packages/gateway/src/icon-routes.js";

/** Records content reads, as opposed to metadata lookups. */
const { reads, recordReads } = vi.hoisted(() => {
  const reads: string[] = [];
  const recordReads = <T extends object>(module: T, names: Array<keyof T>) => ({
    ...module,
    ...Object.fromEntries(names.map((name) => [name, (path: unknown, ...rest: unknown[]) => {
      reads.push(String(path));
      return (module[name] as (...args: unknown[]) => unknown)(path, ...rest);
    }])),
  });
  return { reads, recordReads };
});
vi.mock("node:fs", async (load) => recordReads(await load<typeof import("node:fs")>(), ["createReadStream", "readFileSync"]));
vi.mock("node:fs/promises", async (load) => recordReads(await load<typeof import("node:fs/promises")>(), ["readFile"]));

const TOKEN = "synthetic-runtime-token-for-isolation";
const owner = { authorization: `Bearer ${TOKEN}` };
const JWT_SECRET = "synthetic-jwt-secret-for-isolation-tests";
let home: string;
let app: Hono;
let manager: ProcessManager | undefined;
let child: Server;
let childHeaders: Record<string, unknown>;

const cookie = (slug: string, payload: { native?: true } = {}) => {
  const now = Math.floor(Date.now() / 1000);
  return `matrix_app_session__${slug}=${signAppSession(deriveAppSessionKey(TOKEN, slug), {
    v: 1, slug, principal: "gateway-owner", scope: "personal", iat: now, exp: now + 600, ...payload,
  })}`;
};
const nativeSession = (slug = "notes") => ({ cookie: cookie(slug, { native: true }) });
const platformUser = { "x-platform-user-id": "owner", "x-platform-verified": createHmac("sha256", TOKEN).update("owner").digest("hex") };
/** Creates and redeems an app session the way a client does; returns its document. */
async function launch(create: Record<string, string>, redeem: Record<string, string> = {}) {
  const minted = await app.request("http://gateway.test/api/apps/notes/session-token", { method: "POST", headers: create });
  expect(minted.status).toBe(200);
  const redeemed = await app.request(`http://gateway.test${(await minted.json() as { launchUrl: string }).launchUrl}`, { headers: redeem });
  expect(redeemed.status).toBe(302);
  return get("/apps/notes/", { cookie: redeemed.headers.get("set-cookie")!.split(";")[0]! });
}
const get = (path: string, headers: Record<string, string> = {}, method = "GET") =>
  app.request(`http://gateway.test${path}`, { method, headers: { cookie: cookie("notes"), ...headers } });

function expectIsolated(response: Response) {
  const csp = response.headers.get("content-security-policy") ?? "";
  const sandbox = csp.split(/[,;]/).map((part) => part.trim()).filter((part) => part.startsWith("sandbox"));
  expect(sandbox).toEqual(["sandbox allow-scripts allow-forms allow-popups allow-downloads"]);
  expect(response.headers.get("x-content-type-options")).toBe("nosniff");
}
/**
 * Owner-file markup: served inert (a scriptless sandbox, the stricter policy) outside the shell's
 * app frame, and any document-capable type still gets the owner sandbox. Never without a sandbox.
 */
function expectInertOwnerMarkup(response: Response) {
  const csp = response.headers.get("content-security-policy") ?? "";
  const sandbox = csp.split(/[,;]/).map((part) => part.trim()).filter((part) => part.startsWith("sandbox"));
  expect(sandbox).toContain("sandbox");
  expect(sandbox.filter((part) => part !== "sandbox" && part !== "sandbox allow-scripts allow-forms allow-popups allow-downloads")).toEqual([]);
  expect(response.headers.get("content-security-policy")).toContain("default-src 'none'");
  expect(response.headers.get("content-type")).toMatch(/^(?:text\/plain|image\/svg\+xml)/);
  expect(response.headers.get("x-content-type-options")).toBe("nosniff");
}
function expectNeverCached(response: Response) {
  expect(response.headers.get("cache-control")).toBe("private, no-store");
  expect(response.headers.get("cdn-cache-control")).toBe("no-store");
  expect(response.headers.get("cloudflare-cdn-cache-control")).toBe("no-store");
}
/** What a browser sends when it may show the answer as a document; plain HTTP pages send no destination. */
const DOCUMENT_DESTINATIONS = ["document", "iframe", "frame", "embed", "object", "fencedframe", undefined];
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
  await write("apps/notes/matrix.json", JSON.stringify({ ...manifest, name: "notes", slug: "notes", runtime: "static", listingTrust: "first_party" }));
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
    if (type === "304") { res.writeHead(304).end(); return; }
    res.writeHead(200, {
      ...(type === "none" ? {} : { "content-type": type ?? "text/html" }), "service-worker-allowed": "/",
      "cache-control": "public, max-age=31536000", "last-modified": "Wed, 01 Jul 2026 00:00:00 GMT", "content-security-policy": "default-src *", etag: '"child"',
      "cdn-cache-control": "public, max-age=60", "cloudflare-cdn-cache-control": "public, max-age=60",
    }).end("<p>server</p>");
  });
  await new Promise<void>((resolve, reject) => { child.once("error", reject).listen(0, "127.0.0.1", resolve); });
  vi.spyOn(ProcessManager.prototype, "ensureRunning").mockResolvedValue({ port: (child.address() as AddressInfo).port } as never);

  app = new Hono();
  registerGatewayAccessMiddleware(app, {
    resolveAllowedOrigin: () => undefined, devAppAuthBypass: false, authToken: TOKEN, auth: {},
  });
  registerFileRoutes(app, { homePath: home });
  registerIconRoutes(app, home);
  await registerHomeUtilityRoutes({ app, homePath: home } as never);
  manager = registerAppRuntimeRoutes(app, {
    homePath: home, appSessionMasterSecret: TOKEN, devAppAuthBypass: false, publicHost: "gateway.test", onAppError: () => {},
  });
});

afterEach(async () => {
  // Setup may have failed before either existed.
  await manager?.shutdownAll();
  if (child?.listening) await new Promise((resolve) => child.close(resolve));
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

  it("isolates the page for a browser-created or older app session, and for a signed-in caller", async () => {
    const created = await app.request("http://gateway.test/api/apps/notes/session", { method: "POST", headers: owner });
    expectIsolated(await get("/apps/notes/", { cookie: created.headers.get("set-cookie")!.split(";")[0]! }));
    expectIsolated(await get("/apps/notes/"));
    expectIsolated(await get("/apps/notes/", { ...nativeSession(), ...owner, ...platformUser }));
  });

  it("ignores a native app session that belongs to another app or is not signed", async () => {
    const [name, token] = cookie("server", { native: true }).split("=");
    expect(name).toBe("matrix_app_session__server");
    for (const value of [token, `${token}x`]) {
      const response = await get("/apps/notes/", { cookie: `matrix_app_session__notes=${value}`, accept: "text/html" });
      expect(response.status).toBe(401);
      expectIsolated(response);
    }
  });

  it("isolates error pages and never revives a stored document", async () => {
    expectIsolated(await app.request("http://gateway.test/apps/notes/", { headers: { ...owner, accept: "text/html" } }));
    const etag = (await get("/apps/notes/")).headers.get("etag")!;
    const revalidated = await get("/apps/notes/", { ...owner, "if-none-match": etag });
    expect(revalidated.status).toBe(200);
    expectNeverCached(revalidated);
    expectIsolated(revalidated);
  });

  it.each(["", "?type=application/xhtml%2Bxml", "?type=none", "?type=text/plain,text/html"])(
    "isolates node app documents whatever headers the app sends (%s)", async (query) => {
      const response = await get(`/apps/server/${query}`, { ...owner, cookie: cookie("server"), "if-none-match": "x" });
      expect(response.status).toBe(200);
      expectIsolated(response);
      expectNeverCached(response);
      expect(response.headers.get("service-worker-allowed")).toBeNull();
    });

  it("lets the browser revalidate everything but documents, and never revives them as documents", async () => {
    const etag = (await get("/apps/notes/assets/app.js", owner)).headers.get("etag")!;
    for (const dest of ["script", "style", "font", "image", "worker", "empty"]) {
      const response = await get("/apps/notes/assets/app.js", { ...owner, "if-none-match": etag, "sec-fetch-dest": dest });
      expect(response.status, dest).toBe(304);
      // A 304 updates the stored headers, so it must not replace the script's own policy.
      expect(response.headers.get("content-security-policy")).toBeNull();
      expect(response.headers.get("etag")).toBe(etag);
      expect(await response.text()).toBe("");
    }
    for (const dest of DOCUMENT_DESTINATIONS) {
      const response = await get("/apps/notes/assets/app.js", { ...owner, "if-none-match": etag, ...(dest ? { "sec-fetch-dest": dest } : {}) });
      expect(response.status, dest).toBe(200);
    }
  });

  it("answers 304 only for inert content that still matches, also for app servers", async () => {
    const revalidate = (type: string, headers: Record<string, string>) =>
      get(`/apps/server/?type=${type}`, { ...owner, cookie: cookie("server"), "sec-fetch-dest": "style", ...headers });
    const modified = "Wed, 01 Jul 2026 00:00:00 GMT";
    for (const headers of [
      { "if-none-match": '"child"' }, { "if-none-match": '"old", W/"child"' }, { "if-none-match": "*" }, { "if-modified-since": modified },
    ]) {
      const inert = await revalidate("text/css", headers);
      expect(inert.status, JSON.stringify(headers)).toBe(304);
      expect(inert.headers.get("content-security-policy")).toBeNull();
      // An SVG that an image loads can be opened as a document later.
      for (const type of ["image/svg%2Bxml", "text/html", "none"]) {
        const document = await revalidate(type, headers);
        expect(document.status, type).toBe(200);
        expectIsolated(document);
        expect(document.headers.get("content-security-policy")).toContain("default-src *");
      }
    }
    for (const headers of [
      { "if-none-match": '"old"' }, { "if-none-match": '"old"', "if-modified-since": modified }, { "if-modified-since": "Tue, 30 Jun 2026 00:00:00 GMT" },
      { "if-modified-since": "never" }, {},
    ]) expect((await revalidate("text/css", headers)).status, JSON.stringify(headers)).toBe(200);
  });

  it("refuses a 304 that the app server chose itself", async () => {
    const response = await get("/apps/server/?type=304", { ...owner, cookie: cookie("server"), "if-none-match": '"child"', "sec-fetch-dest": "style" });
    expect(response.status).toBe(502);
    expect(isInertContentType(response.headers.get("content-type"))).toBe(true);
  });

  it("leaves scripts and styles alone", async () => {
    for (const path of ["app.js", "style.css", "assets/app.js"]) {
      const response = await get(`/apps/notes/${path}`, owner);
      expect(response.status).toBe(200);
      expectRealOrigin(response);
    }
  });
});

describe("app documents of a native app session", () => {
  it("keeps the real origin and withholds credentials from the app server", async () => {
    expectRealOrigin(await get("/apps/notes/", { ...nativeSession(), ...owner, "x-forwarded-host": "app.test" }));
    const server = await get("/apps/server/", nativeSession("server"));
    expectRealOrigin(server);
    expectNeverCached(server);
    expect(childHeaders).not.toHaveProperty("authorization");
  });

  it("records a native creator only for a client that presents its own credential", async () => {
    const proxied = { "x-forwarded-for": "203.0.113.9" };
    const jwt = await new SignJWT({ handle: "owner", gateway_url: "https://gateway.test" }).setProtectedHeader({ alg: "HS256" })
      .setSubject("owner").setIssuer("matrix-os-platform").setAudience("matrix-os-sync").setIssuedAt().setExpirationTime("5m")
      .sign(new TextEncoder().encode(JWT_SECRET));
    vi.stubEnv("PLATFORM_JWT_SECRET", JWT_SECRET);
    vi.stubEnv("PLATFORM_JWT_PUBLIC_KEY", undefined);
    vi.stubEnv("MATRIX_HANDLE", undefined);
    vi.stubEnv("MATRIX_RUNTIME_SLOT", undefined);
    // Electron's network stack marks its own requests with "none".
    expectRealOrigin(await launch({ ...owner, ...platformUser, "sec-fetch-site": "none" }, { "sec-fetch-site": "none" }));
    expectRealOrigin(await launch({ ...owner, ...platformUser, ...proxied }));
    expectRealOrigin(await launch({ authorization: `Bearer ${jwt}`, ...proxied }));
    // An ingress may add the runtime credential to any caller's request, with or without forwarding headers.
    expectIsolated(await launch({ ...owner, ...proxied }));
    expectIsolated(await launch(owner));
    for (const create of [owner, { ...owner, ...platformUser, ...proxied }, { authorization: `Bearer ${jwt}` }]) {
      expectIsolated(await launch({ ...create, origin: "http://gateway.test" }));
      expectIsolated(await launch({ ...create, origin: "null" }));
      expectIsolated(await launch({ ...create, "sec-fetch-site": "same-origin" }));
    }
  });

  it("drops the native marker when a web page opens the launch URL", async () => {
    for (const site of ["same-origin", "same-site", "cross-site"]) {
      expectIsolated(await launch({ ...owner, ...platformUser }, { "sec-fetch-site": site }));
    }
  });
});

describe("app service workers", () => {
  it.each(["/apps/notes/sw.js", "/apps/notes/assets/js/sw.js?v=1", "/apps/notes//sw.js"])("retires %s whatever scope it was registered for", async (path) => {
    for (const headers of [owner, nativeSession()]) {
      const response = await get(path, { ...headers, "service-worker": "script" });
      expect(response.headers.get("content-type")).toContain("text/javascript");
      expectNeverCached(response);
      expect(await response.text()).toContain("registration.unregister()");
      expect(response.headers.get("service-worker-allowed")).toBe("/");
    }
  });

  it.each(["/apps/notes/assets/app.js", "/files/apps/notes/app.js"])("keeps a stored %s apart from worker script requests", async (path) => {
    const full = await get(path, owner);
    expect(full.status).toBe(200);
    expect(full.headers.get("vary")).toContain("Service-Worker");
    const revalidated = await get(path, { ...owner, "sec-fetch-dest": "script", "if-none-match": full.headers.get("etag") ?? "*" });
    expect(revalidated.status).toBe(304);
    expect(revalidated.headers.get("vary")).toContain("Service-Worker");
  });

  it("never widens the scope for app scripts or owner files", async () => {
    expect((await get("/apps/server/sw.js", { cookie: cookie("server") })).headers.get("service-worker-allowed")).toBeNull();
    const response = await get("/files/apps/notes/app.js", { ...owner, "service-worker": "script" });
    expect(await response.text()).toContain("registration.unregister()");
    expect(response.headers.get("service-worker-allowed")).toBeNull();
    // Server-backed modules could register wider workers before, like apps.
    expect((await get("/modules/fixture/sw.js", { ...owner, "service-worker": "script" })).headers.get("service-worker-allowed")).toBe("/");
  });
});

describe("owner files", () => {
  it.each([
    "/files/apps/notes/index.html", "/files/apps/notes/icon.svg", "/files/apps/notes/index%2Ehtml",
    "/api/files/blob?path=apps/notes/index.html", "/api/files/media?path=apps/notes/icon.svg",
  ])("never runs %s on the owner's origin", async (path) => {
    expectInertOwnerMarkup(await get(path, owner));
    expectInertOwnerMarkup(await get(path, { ...owner, ...nativeSession() }));
  });

  // Outcome: a legacy file app still opens in the shell's app frame, with an opaque origin.
  // Fault guarded: the one path that runs an owner page losing its sandbox, or going blank.
  it("runs an owner page only for the shell's app frame, in the owner sandbox", async () => {
    for (const dest of ["iframe", "frame"]) {
      const framed = await get("/files/apps/notes/index.html", { ...owner, "sec-fetch-dest": dest });
      expect(framed.headers.get("content-type")).toContain("text/html");
      expect(framed.headers.get("content-disposition")).toBeNull();
      expectIsolated(framed);
    }
    for (const dest of ["document", "embed", "object", "empty"]) {
      expectInertOwnerMarkup(await get("/files/apps/notes/index.html", { ...owner, "sec-fetch-dest": dest }));
    }
    expectInertOwnerMarkup(await get("/api/files/blob?path=apps/notes/index.html", { ...owner, "sec-fetch-dest": "iframe" }));
  });

  it("isolates icons served without a login and range responses", async () => {
    await write("system/icons/custom.svg", "<svg xmlns='http://www.w3.org/2000/svg'/>");
    expectIsolated(await get("/icons/custom.svg"));
    expectInertOwnerMarkup(await get("/files/system/icons/custom.svg"));
    const range = await get("/api/files/media?path=apps/notes/index.html", { ...owner, range: "bytes=0-3" });
    expect(range.status).toBe(206);
    expectInertOwnerMarkup(range);
  });

  it("answers document requests in full, so the sandbox joins the document's own policy", async () => {
    await write("system/modules.json", JSON.stringify([{ name: "fixture", port: (child.address() as AddressInfo).port, status: "running" }]));
    await write("system/icons/custom.svg", "<svg xmlns='http://www.w3.org/2000/svg'/>");
    for (const path of ["/modules/fixture/", "/icons/custom.svg", "/files/system/icons/custom.svg"]) {
      const validator = { ...owner, "if-none-match": (await get(path, owner)).headers.get("etag")! };
      for (const dest of DOCUMENT_DESTINATIONS) {
        const response = await get(path, { ...validator, ...(dest ? { "sec-fetch-dest": dest } : {}) });
        expect(response.status, `${path} ${dest}`).toBe(200);
        if (path.startsWith("/files/")) expectInertOwnerMarkup(response); else expectIsolated(response);
        // Content under its own cache policy keeps it.
        expect(response.headers.get("cache-control")).toContain("public");
        if (path.startsWith("/modules/")) expect(response.headers.get("content-security-policy")).toContain("default-src *");
      }
      // Content that can become a document is sent in full for other requests too.
      for (const dest of ["image", "empty"]) {
        const response = await get(path, { ...validator, "sec-fetch-dest": dest });
        expect(response.status, `${path} ${dest}`).toBe(200);
        if (path.startsWith("/files/")) expectInertOwnerMarkup(response); else expectIsolated(response);
      }
    }
    await write("system/icons/plain.png", "png");
    const etag = (await get("/icons/plain.png")).headers.get("etag")!;
    const icon = await get("/icons/plain.png", { "if-none-match": etag, "sec-fetch-dest": "image" });
    expect(icon.status).toBe(304);
    expect(icon.headers.get("cache-control")).toContain("public");
    expect(icon.headers.get("content-security-policy")).toBeNull();
  });

  it("revalidates its own inert files from their metadata, but never reads past a document type", async () => {
    const files = { "system/icons/plain.png": "/icons/plain.png", "system/pic.png": "/files/system/pic.png", "system/icons/custom.svg": "/icons/custom.svg",
      "apps/notes/app.js": "/apps/notes/app.js", "apps/notes/style.css": "/apps/notes/style.css", "apps/notes/font.woff2": "/apps/notes/font.woff2",
      "apps/notes/icon.svg": "/apps/notes/icon.svg", "apps/notes/index.html": "/apps/notes/index.html", "system/pic.svg": "/files/system/pic.svg" };
    for (const [file, path] of Object.entries(files)) {
      await write(file, "content");
      const etag = (await get(path, owner)).headers.get("etag")!;
      reads.length = 0;
      const revalidated = await get(path, { ...owner, "if-none-match": `W/${etag}`, "sec-fetch-dest": "image" });
      await revalidated.arrayBuffer();
      const inert = !/svg|html/.test(path);
      expect(revalidated.status, path).toBe(inert ? 304 : 200);
      expect(reads, path).toEqual(inert ? [] : [join(home, file)]);
      expect((await get(path, { ...owner, "if-none-match": etag })).status, path).toBe(200);
    }
  });

  it("serves unknown markup extensions as inert text", async () => {
    const response = await get("/files/apps/notes/page.xhtml", owner);
    expect(isInertContentType(response.headers.get("content-type"))).toBe(true);
    expect(response.headers.get("x-content-type-options")).toBe("nosniff");
  });
});
