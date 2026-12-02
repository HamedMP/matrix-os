import { createHmac } from "node:crypto";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { createRequire } from "node:module";
import type { AddressInfo } from "node:net";
import { createServer, request as httpRequest } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Hono } from "hono";
import { afterEach, expect, it, vi } from "vitest";
import { createAdaptorServer } from "../../packages/gateway/node_modules/@hono/node-server";
import { registerGatewayAccessMiddleware } from "../../packages/gateway/src/server/access-middleware.js";
import { registerAppRuntimeRoutes } from "../../packages/gateway/src/server/app-runtime-routes.js";
import { registerFileRoutes } from "../../packages/gateway/src/server/file-routes.js";
import { appDomainServiceWorkerResponse } from "../../packages/platform/src/app-domain-service-worker.js";
import { APP_IFRAME_SANDBOX, injectBridgeIntoAppHtml } from "../../shell/src/components/app-viewer-helpers.js";

const require = createRequire(new URL("../../shell/package.json", import.meta.url));
const TOKEN = "synthetic-runtime-token-for-browser-check";
const cleanups: Array<() => unknown> = [];
afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup();
  vi.unstubAllEnvs();
});

const APP = `<!doctype html><html><head></head><body><script type="module" src="./assets/app.js"></script></body></html>`;
// Reports what the page can do; runs as a module so asset loading is covered too.
const SCRIPT = `
const attempt = async (run) => { try { return await run(); } catch { return "blocked"; } };
const report = {
  type: "report", origin: self.origin, bridge: typeof window.MatrixOS,
  api: await attempt(async () => (await fetch("/api/files/stat?path=apps/fixture/matrix.json")).status),
  storage: await attempt(() => { localStorage.setItem("probe", "1"); return "available"; }),
  worker: await attempt(async () => { await navigator.serviceWorker.register("/apps/fixture/assets/app.js"); return "registered"; }),
};
document.documentElement.dataset.report = JSON.stringify(report);
parent.postMessage(report, "*");`;

const SVG = `<svg xmlns="http://www.w3.org/2000/svg"><script>document.documentElement.setAttribute("data-origin", self.origin)</script></svg>`;
// Answers from storage by address alone, as Matrix's workers did for images.
const EARLIER_MATRIX_WORKER = `
self.addEventListener("activate", (event) => event.waitUntil(self.clients.claim()));
self.addEventListener("fetch", (event) => {
  if (event.request.url.endsWith(".svg")) event.respondWith(caches.match(event.request).then((hit) => hit ?? fetch(event.request)));
});`;

it("keeps raw app pages away from the owner's origin in a real browser", async () => {
  vi.stubEnv("MATRIX_AUTH_TOKEN", TOKEN);
  const home = await mkdtemp(join(tmpdir(), "document-isolation-browser-"));
  cleanups.push(() => rm(home, { recursive: true, force: true }));
  await mkdir(join(home, "apps/fixture/assets"), { recursive: true });
  await writeFile(join(home, "apps/fixture/matrix.json"), JSON.stringify({
    name: "fixture", slug: "fixture", version: "1.0.0", runtime: "static", runtimeVersion: "^1.0.0", listingTrust: "first_party",
  }));
  await writeFile(join(home, "apps/fixture/index.html"), APP);
  await writeFile(join(home, "apps/fixture/assets/app.js"), SCRIPT);
  await writeFile(join(home, "apps/fixture/icon.svg"), SVG);
  const inline = `<script type="module">${SCRIPT}</script>`;
  await writeFile(join(home, "apps/fixture/inline.html"), inline);

  const app = new Hono();
  registerGatewayAccessMiddleware(app, { resolveAllowedOrigin: () => undefined, devAppAuthBypass: false, authToken: TOKEN, auth: {} });
  registerFileRoutes(app, { homePath: home });
  const manager = registerAppRuntimeRoutes(app, {
    homePath: home, appSessionMasterSecret: TOKEN, devAppAuthBypass: false, publicHost: "localhost", onAppError: () => {},
  });
  cleanups.push(() => manager.shutdownAll());
  const gateway = createAdaptorServer({ fetch: app.fetch });
  await new Promise<void>((resolve, reject) => { gateway.once("error", reject).listen(0, "127.0.0.1", resolve); });
  cleanups.push(() => gateway.close());
  const gatewayPort = (gateway.address() as AddressInfo).port;

  // An ingress that signs the owner in, as a self-hosted install does.
  let servesEarlierWorker = true;
  let matrixWorker = EARLIER_MATRIX_WORKER;
  let servesEarlierSvg = true;
  let finishStream = () => {};
  const documentRequests: Array<{ url?: string; cacheControl?: string; referer?: string }> = [];
  const ingress = createServer((req, res) => {
    if (req.url?.startsWith("/files/probe/")) {
      documentRequests.push({ url: req.url, cacheControl: req.headers["cache-control"], referer: req.headers.referer });
      if (req.url.endsWith("/offline")) { req.socket.destroy(); return; }
      if (req.url.endsWith("/redirect")) { res.writeHead(302, { location: "/files/probe/target", "set-cookie": "probe=kept; Path=/" }).end(); return; }
      res.writeHead(200, { "content-type": "text/html" });
      if (req.url.endsWith("/stream")) { res.write(`<p id="first">first</p>${" ".repeat(4096)}`); finishStream = () => res.end(`<p id="last">last</p>`); return; }
      res.end("<p id=target>target</p>");
      return;
    }
    if (req.url?.endsWith("/icon.svg?stored") && servesEarlierSvg) {
      res.writeHead(200, { "content-type": "image/svg+xml", "cache-control": "public, max-age=86400, immutable" }).end(SVG);
      return;
    }
    if (req.url === "/service-worker.js") { res.writeHead(200, { "content-type": "text/javascript", "cache-control": "no-store" }).end(matrixWorker); return; }
    if (req.headers["service-worker"] && servesEarlierWorker) {
      res.writeHead(200, { "content-type": "text/javascript", "service-worker-allowed": "/" }).end("/* earlier worker */");
      return;
    }
    if (req.url === "/") { res.writeHead(200, { "content-type": "text/html" }).end("<body></body>"); return; }
    req.pipe(httpRequest({
      host: "127.0.0.1", port: gatewayPort, path: req.url, method: req.method,
      headers: { ...req.headers, authorization: `Bearer ${TOKEN}`, "x-real-ip": "127.0.0.1" },
    }, (upstream) => { res.writeHead(upstream.statusCode ?? 502, upstream.headers); upstream.pipe(res); }));
  });
  await new Promise<void>((resolve, reject) => { ingress.once("error", reject).listen(0, "127.0.0.1", resolve); });
  cleanups.push(() => ingress.close());
  const origin = `http://localhost:${(ingress.address() as AddressInfo).port}`;

  const { chromium } = require("@playwright/test") as typeof import("@playwright/test");
  const browser = await chromium.launch({ executablePath: process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE, headless: true });
  cleanups.push(() => browser.close());
  const context = await browser.newContext();
  const page = await context.newPage();
  const readReport = async () => {
    await page.waitForSelector("html[data-report]", { state: "attached" });
    return JSON.parse((await page.getAttribute("html", "data-report"))!) as Record<string, unknown>;
  };

  await page.goto(`${origin}/`);
  expect(await page.evaluate(async () => (await fetch("/api/apps/fixture/session", { method: "POST" })).status)).toBe(200);

  // The web shell's path: fetch the HTML, then run it in the sandboxed srcdoc frame.
  const html = await page.evaluate(async () => (await fetch("/apps/fixture/")).text());
  const framed = await page.evaluate(({ srcdoc, sandbox }) => new Promise((resolve) => {
    addEventListener("message", (event) => { if (event.data?.type === "report") resolve(event.data); });
    const frame = document.createElement("iframe");
    frame.setAttribute("sandbox", sandbox);
    frame.srcdoc = srcdoc;
    document.body.append(frame);
  }), { srcdoc: injectBridgeIntoAppHtml(html, "fixture", {}, `${origin}/apps/fixture/`), sandbox: APP_IFRAME_SANDBOX });
  expect(framed).toMatchObject({ origin: "null", api: "blocked", bridge: "object" });

  const isolated = { origin: "null", api: "blocked", storage: "blocked", worker: "blocked" };
  for (const path of ["/apps/fixture/", "/apps/fixture/inline.html", "/files/apps/fixture/inline.html", "/api/files/blob?path=apps/fixture/inline.html"]) {
    await page.goto(`${origin}${path}`);
    expect(await readReport(), path).toMatchObject(isolated);
    await page.reload();
    expect(await readReport(), `${path} reloaded`).toMatchObject(isolated);
  }

  // An earlier app worker retires on its next update, also when its scope is wider than the app.
  // Only a trusted page can register one here: every isolated page above reports `worker: "blocked"`.
  await page.goto(`${origin}/`);
  const registerWorker = (scope: string) => page.evaluate(async (scope) => {
    try { await navigator.serviceWorker.register("/apps/fixture/assets/worker.js", { scope }); return "registered"; } catch (error) { return (error as Error).name; }
  }, scope);
  expect(await registerWorker("/")).toBe("registered");
  await expect.poll(() => page.evaluate(async () => (await navigator.serviceWorker.getRegistrations())[0]?.active?.state), { timeout: 10_000 }).toBe("activated");
  servesEarlierWorker = false;
  await page.evaluate(async () => { for (const worker of await navigator.serviceWorker.getRegistrations()) await worker.update(); });
  await expect.poll(() => page.evaluate(async () => (await navigator.serviceWorker.getRegistrations()).length), { timeout: 10_000 }).toBe(0);

  // After the update, neither Matrix worker answers a navigation from storage, whichever cache holds the page.
  for (const [current, script] of [
    ["matrix-os-static-app-v4", await appDomainServiceWorkerResponse().text()],
    ["matrix-os-static-v4", await readFile("shell/public/service-worker.js", "utf8")],
  ] as const) {
    matrixWorker = EARLIER_MATRIX_WORKER;
    // From a Matrix page: the workers leave an app page that another site or a typed address opens to the browser.
    const openFromShell = async (path: string) => {
      await page.goto(`${origin}/`);
      await Promise.all([page.waitForURL(`${origin}${path}`), page.evaluate((url) => { location.href = url; }, path)]);
      return page.getAttribute("svg", "data-origin");
    };
    const openSvg = () => openFromShell("/apps/fixture/icon.svg");
    const store = (name: string) => page.evaluate(async ({ name, svg }) => {
      await (await caches.open(name)).put("/apps/fixture/icon.svg", new Response(svg, { headers: { "content-type": "image/svg+xml" } }));
    }, { name, svg: SVG });
    await page.goto(`${origin}/`);
    await store("matrix-os-static-v3");
    await page.evaluate(async () => {
      const controlled = new Promise((resolve) => navigator.serviceWorker.addEventListener("controllerchange", resolve, { once: true }));
      await navigator.serviceWorker.register("/service-worker.js", { scope: "/", updateViaCache: "none" });
      await controlled;
    });
    expect(await openSvg(), "the fixture reproduces a stored page").toBe(origin);

    // The browser's HTTP cache holds one too, under the one-day immutable policy of owner images.
    const openCachedSvg = () => openFromShell("/apps/fixture/icon.svg?stored");
    servesEarlierSvg = true;
    expect(await openCachedSvg()).toBe(origin);
    servesEarlierSvg = false;
    expect(await openCachedSvg(), "the fixture reproduces an HTTP cache entry").toBe(origin);

    matrixWorker = script;
    await page.goto(`${origin}/`);
    await page.evaluate(async () => {
      const registration = (await navigator.serviceWorker.getRegistration())!;
      await registration.update();
      // The shell page sends this message to a waiting worker.
      registration.waiting?.postMessage("skipWaiting");
      registration.installing?.addEventListener("statechange", () => registration.waiting?.postMessage("skipWaiting"));
    });
    await expect.poll(() => page.evaluate(() => caches.keys()), { timeout: 10_000 }).not.toContain("matrix-os-static-v3");
    expect(await openSvg()).toBe("null");
    expect(await openCachedSvg()).toBe("null");

    // Frames, redirects, streams and failures still work through the worker.
    await page.goto(`${origin}/`);
    await page.evaluate(() => { const frame = document.createElement("iframe"); frame.src = "/apps/fixture/icon.svg?stored"; document.body.append(frame); });
    await expect.poll(() => page.frames()[1]?.getAttribute("svg", "data-origin", { timeout: 1_000 }), { timeout: 10_000 }).toBe("null");
    documentRequests.length = 0;
    await page.evaluate(() => { location.href = "/files/probe/redirect"; });
    await page.waitForSelector("#target");
    expect(page.url()).toBe(`${origin}/files/probe/target`);
    expect((await context.cookies()).some((cookie) => cookie.name === "probe")).toBe(true);
    expect(documentRequests).toEqual(["redirect", "target"].map((name) => expect.objectContaining({ url: `/files/probe/${name}`, cacheControl: "no-cache", referer: `${origin}/` })));
    await page.goto(`${origin}/files/probe/stream`, { waitUntil: "commit" });
    await page.waitForSelector("#first");
    expect(await page.locator("#last").count()).toBe(0);
    finishStream();
    await page.waitForSelector("#last");
    await expect(page.goto(`${origin}/files/probe/offline`)).rejects.toThrow("net::ERR");
    await page.waitForURL("chrome-error://chromewebdata/");

    await page.goto(`${origin}/`);
    await store(current);
    expect(await page.evaluate(() => navigator.serviceWorker.controller?.state)).toBe("activated");
    expect(await openSvg()).toBe("null");
    await page.goto(`${origin}/`);
    await page.evaluate(async () => {
      await (await navigator.serviceWorker.getRegistration())!.unregister();
      for (const name of await caches.keys()) await caches.delete(name);
    });
  }

  // A session that a page creates, or a native launch URL that a page opens, never gives the real origin.
  const direct = `http://localhost:${gatewayPort}`;
  const inlinePage = (launchUrl: string) => `${direct}${launchUrl.replace("/fixture/?", "/fixture/inline.html?")}`;
  const mint = async () => {
    const minted = await app.request("/api/apps/fixture/session-token", { method: "POST", headers: {
      authorization: `Bearer ${TOKEN}`, "x-platform-user-id": "owner",
      "x-platform-verified": createHmac("sha256", TOKEN).update("owner").digest("hex"),
    } });
    return ((await minted.json()) as { launchUrl: string }).launchUrl;
  };
  const pageCreated = await page.evaluate(async () => (await (await fetch("/api/apps/fixture/session-token", { method: "POST", referrerPolicy: "no-referrer" })).json()).launchUrl as string);
  await page.goto(inlinePage(pageCreated));
  expect(await readReport()).toMatchObject(isolated);
  await page.goto(`${origin}/`);
  await page.evaluate((url) => { location.href = url; }, inlinePage(await mint()));
  await page.waitForURL(`${direct}/apps/fixture/inline.html`);
  expect(await readReport()).toMatchObject(isolated);

  // A native client's app session keeps the real origin, which has no owner authority.
  await page.goto(`${direct}${await mint()}`);
  expect(await readReport()).toMatchObject({ origin: direct, api: 401, storage: "available" });
  await expect.poll(() => page.evaluate(async () => (await navigator.serviceWorker.getRegistrations()).length), { timeout: 10_000 }).toBe(0);
}, 60_000);
