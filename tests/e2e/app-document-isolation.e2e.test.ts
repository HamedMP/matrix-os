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
import { HTTP_CACHE_RESET_PATH, httpCacheResetResponse } from "../../packages/contracts/src/service-worker-retirement.js";
import { appDomainServiceWorkerResponse } from "../../packages/platform/src/app-domain-service-worker.js";
import { APP_IFRAME_SANDBOX, OWNER_PAGE_HEADER, appDocumentSource, injectBridgeIntoAppHtml } from "../../shell/src/components/app-viewer-helpers.js";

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
  let servesEarlierDocuments = true;
  const pageTypes = { svg: "image/svg+xml", html: "text/html" };
  const ingress = createServer((req, res) => {
    const stored = /\.(svg|html)\?stored/.exec(req.url ?? "")?.[1] as keyof typeof pageTypes | undefined;
    if (stored && servesEarlierDocuments) {
      res.writeHead(200, { "content-type": pageTypes[stored], "cache-control": "public, max-age=31536000, immutable" }).end(stored === "svg" ? SVG : "<p>page</p>");
      return;
    }
    if (req.url === HTTP_CACHE_RESET_PATH) { const reset = httpCacheResetResponse(); res.writeHead(reset.status, Object.fromEntries(reset.headers)).end(); return; }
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
  const elsewhere = createServer((_req, res) => { res.writeHead(200, { "content-type": "text/html" }).end("<body></body>"); });
  await new Promise<void>((resolve, reject) => { elsewhere.once("error", reject).listen(0, "127.0.0.1", resolve); });
  cleanups.push(() => elsewhere.close());
  const elsewherePort = (elsewhere.address() as AddressInfo).port;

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
  for (const path of ["/apps/fixture/", "/apps/fixture/inline.html"]) {
    await page.goto(`${origin}${path}`);
    expect(await readReport(), path).toMatchObject(isolated);
    await page.reload();
    expect(await readReport(), `${path} reloaded`).toMatchObject(isolated);
  }
  // An owner-file URL opened as a page is inert: plain text under a scriptless sandbox, never run.
  for (const path of ["/files/apps/fixture/inline.html", "/api/files/blob?path=apps/fixture/inline.html"]) {
    const opened = (await page.goto(`${origin}${path}`))!;
    expect(opened.headers()["content-type"], path).toContain("text/plain");
    expect(opened.headers()["content-security-policy"], path).toContain("sandbox;");
    expect(await page.locator("html[data-report]").count(), path).toBe(0);
  }
  // A frame pointed at an owner-file URL gets the same inert answer: a frame load proves nothing
  // about who asked, so the page does not run there, sandboxed or not (ENG-764 Codex r8 P1-1).
  await page.goto(`${origin}/`);
  for (const sandbox of [APP_IFRAME_SANDBOX, null]) {
    const ran = await page.evaluate(({ src, sandbox }) => new Promise((resolve) => {
      addEventListener("message", (event) => { if (event.data?.type === "report") resolve("ran"); });
      const frame = document.createElement("iframe");
      if (sandbox) frame.setAttribute("sandbox", sandbox);
      frame.addEventListener("load", () => setTimeout(() => resolve("inert"), 500));
      frame.src = src;
      document.body.append(frame);
    }), { src: "/files/apps/fixture/inline.html", sandbox });
    expect(ran, `frame with sandbox ${sandbox}`).toBe("inert");
  }
  // A legacy file app still runs the way the shell opens it: the page's text, read from /files/
  // and marked by the gateway as the owner's own, in the sandboxed srcdoc frame with the bridge.
  const legacyPage = appDocumentSource("apps/fixture/inline.html", origin);
  if (legacyPage.kind !== "page") throw new Error("a legacy file app is a page");
  const read = await page.evaluate(async (url) => {
    const response = await fetch(url);
    return { text: await response.text(), type: response.headers.get("content-type"), ownerPage: response.headers.get("x-matrix-owner-page") };
  }, legacyPage.url);
  expect(read).toMatchObject({ type: expect.stringContaining("text/plain"), ownerPage: "1" });
  expect(OWNER_PAGE_HEADER).toBe("x-matrix-owner-page");
  const legacy = await page.evaluate(({ srcdoc, sandbox }) => new Promise((resolve) => {
    addEventListener("message", (event) => { if (event.data?.type === "report") resolve(event.data); });
    const frame = document.createElement("iframe");
    frame.setAttribute("sandbox", sandbox);
    frame.srcdoc = srcdoc;
    document.body.append(frame);
  }), { srcdoc: injectBridgeIntoAppHtml(read.text, "fixture/inline", {}, legacyPage.baseHref), sandbox: APP_IFRAME_SANDBOX });
  expect(legacy).toMatchObject({ ...isolated, bridge: "object" });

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
    const openSvg = async () => { await page.goto(`${origin}/apps/fixture/icon.svg`); return page.getAttribute("svg", "data-origin"); };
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

    // The browser's HTTP cache holds documents too, under a long immutable policy and for each way to open one.
    const openStored = async () => {
      const origins: Record<string, string> = {};
      for (const path of ["/files/apps/fixture/icon.svg", "/files/apps/fixture/inline.html", "/apps/fixture/icon.svg"]) {
        for (const [index, opener] of [null, `http://localhost:${elsewherePort}`, `http://127.0.0.1:${elsewherePort}`, origin].entries()) {
          const url = `${origin}${path}?stored=${current}-${index}`;
          await page.goto(opener ? `${opener}/` : "about:blank");
          if (opener) await Promise.all([page.waitForURL(url), page.evaluate((url) => { location.href = url; }, url)]);
          else await page.goto(url);
          origins[`${path} from ${opener}`] = await page.evaluate(() => self.origin);
        }
        await page.goto(`${origin}/`);
        await page.evaluate((src) => new Promise((resolve) => {
          const frame = Object.assign(document.createElement("iframe"), { src, onload: resolve });
          document.body.append(frame);
        }), `${path}?stored=${current}`);
        origins[`${path} in a frame`] = await page.frames()[1]!.evaluate(() => self.origin);
      }
      return origins;
    };
    const everyOrigin = (expected: string, origins: Record<string, string>) => expect(origins).toEqual(Object.fromEntries(Object.keys(origins).map((name) => [name, expected])));
    servesEarlierDocuments = true;
    await openStored();
    servesEarlierDocuments = false;
    everyOrigin(origin, await openStored());

    matrixWorker = script;
    await page.goto(`${origin}/`);
    await page.evaluate(async () => {
      const registration = (await navigator.serviceWorker.getRegistration())!;
      await registration.update();
      // The shell page sends this message to a waiting worker.
      registration.waiting?.postMessage("skipWaiting");
      registration.installing?.addEventListener("statechange", () => registration.waiting?.postMessage("skipWaiting"));
    });
    await expect.poll(() => page.evaluate(async (path) => Boolean(await caches.match(path)), HTTP_CACHE_RESET_PATH), { timeout: 10_000 }).toBe(true);
    expect(await page.evaluate(() => caches.keys())).not.toContain("matrix-os-static-v3");
    expect(await openSvg()).toBe("null");
    everyOrigin("null", await openStored());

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
