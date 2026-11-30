import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { extname, join, resolve } from "node:path";
import { Hono } from "hono";
import { bodyLimit } from "hono/body-limit";
import { KyselyPGlite } from "kysely-pglite";
import { chromium, type Browser } from "playwright";
import { build, type Rollup } from "vite";
import { expect, it } from "vitest";
import { createAppDb } from "../../packages/gateway/src/app-db";
import { createQueryEngine } from "../../packages/gateway/src/app-db-query";
import { createAppRegistry } from "../../packages/gateway/src/app-db-registry";
import { registerBridgeDataRoutes } from "../../packages/gateway/src/server/bridge-routes";
import { buildAppDomainProxyResponse, verifyAppAssetRouteToken } from "../../packages/platform/src/session-routing-proxy";
import { prepareAppBridgeFetch } from "../../shell/src/components/app-capability-request";
import { APP_IFRAME_SANDBOX, appIframePermissions, injectBridgeIntoAppHtml } from "../../shell/src/components/app-viewer-helpers";

const origin = "https://whiteboard-fixture.test";
const prefix = "/vm/fixture/apps/whiteboard/";
const sharedScope = "242c2b1e-b774-4105-a644-cc03a16aa7fa";
const sharedFixturePrefix = `/scoped-fixture/api/collaboration/scopes/${sharedScope}/whiteboard`;
const runtime = { handle: "fixture", runtimeSlot: "primary", platformSecret: "whiteboard-test-fixture-only" } as const;
const contentTypes: Record<string, string> = {
  ".js": "application/javascript", ".css": "text/css", ".woff2": "font/woff2", ".png": "image/png",
};

function hostPage(app: string, shared = false): string {
  const srcDoc = app.replaceAll("&", "&amp;").replaceAll('"', "&quot;");
  return `<!doctype html><style>body{margin:0}iframe{width:100vw;height:100vh;border:0}</style><script type="module">
    import { requestWhiteboardDraft, whiteboardDraftScope } from "/device-draft-store.js";
    import { createSharedWhiteboardQuery } from "/shared-whiteboard-query.js";
    const sharedQuery = ${shared} ? createSharedWhiteboardQuery(${JSON.stringify(sharedScope)}, {
      request: async (scopeId, method, path, body) => {
        const response = await fetch("/scoped-fixture" + path, { method, body: body ? JSON.stringify(body) : undefined });
        if (!response.ok) throw new Error("Fixture scope unavailable");
        return response.json();
      },
    }) : null;
    const scope = whiteboardDraftScope("user_whiteboard_fixture", location.origin + "/vm/fixture");
    const draftRequest = (input) => requestWhiteboardDraft(indexedDB, scope, input);
    window.requestFixtureWhiteboardDraft = draftRequest;
    window.addEventListener("message", async (event) => {
      if (event.source !== document.querySelector("iframe")?.contentWindow || event.data?.type !== "os:bridge-fetch") return;
      const port = event.ports[0];
      const {url,init} = event.data.payload;
      if (url !== "/api/bridge/query" && url !== "/api/bridge/whiteboard-drafts") return;
      try {
        if (sharedQuery) {
          if (url !== "/api/bridge/query") { port.postMessage({ok:false}); return; }
          port.postMessage({ok:true, body:await sharedQuery(JSON.parse(init.body), new AbortController().signal)});
          return;
        }
        if (url === "/api/bridge/whiteboard-drafts") {
          port.postMessage({ok:true, body:await draftRequest(JSON.parse(init.body))});
          return;
        }
        const response = await fetch(url, init);
        port.postMessage({ok:response.ok, body:await response.json()});
      } catch (cause) {
        console.warn("Whiteboard fixture request failed", cause);
        port.postMessage({ok:false});
      } finally {
        port.close();
      }
    });
  </script><iframe title="Whiteboard" sandbox="${APP_IFRAME_SANDBOX}" allow="${appIframePermissions("whiteboard") ?? ""}" srcdoc="${srcDoc}"></iframe>`;
}

it("recovers an offline screenshot from device storage and round-trips it through the signed Whiteboard", async () => {
  const artifact = await mkdtemp(join(tmpdir(), "matrix-whiteboard-test-"));
  const instance = await KyselyPGlite.create();
  const { db, kysely } = createAppDb({ dialect: instance.dialect });
  const engine = createQueryEngine(db);
  let browser: Browser | undefined;
  try {
    browser = await chromium.launch({ executablePath: process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE });
    await build({ root: resolve("home/apps/whiteboard"), logLevel: "silent", build: { outDir: artifact } });
    const bundledStore = await build({
      configFile: false, logLevel: "silent",
      build: {
        write: false,
        lib: { entry: resolve("shell/src/lib/whiteboard-draft-store.ts"), formats: ["es"] },
      },
    });
    const storeChunk = (bundledStore as Rollup.RollupOutput[])[0].output[0];
    if (storeChunk.type !== "chunk") throw new Error("Device draft fixture did not build");
    const bundledSharedQuery = await build({ configFile: false, logLevel: "silent", build: {
      write: false, lib: { entry: resolve("shell/src/lib/whiteboard-shared-query.ts"), formats: ["es"] },
    } });
    const sharedQueryChunk = (bundledSharedQuery as Rollup.RollupOutput[])[0].output[0];
    if (sharedQueryChunk.type !== "chunk") throw new Error("Shared Whiteboard bridge did not build");
    await db.bootstrap();
    const registry = createAppRegistry(db, kysely);
    const manifest = JSON.parse(await readFile("home/apps/whiteboard/matrix.json", "utf8"));
    await db.createAppSchema("whiteboard");
    for (const [table, definition] of Object.entries(manifest.storage.tables as Record<string, {
      columns: Record<string, string>; indexes?: string[]; uniqueIndexes?: string[];
    }>)) {
      await db.createTable("whiteboard", table, definition.columns, definition.indexes, definition.uniqueIndexes);
    }
    await engine.insert("whiteboard", "scenes", { name: "Imported sketches", doc: { version: 1, elements: [] } });

    const gateway = new Hono();
    const provisioned = async () => { await registry.get("whiteboard"); };
    registerBridgeDataRoutes(gateway, {
      homePath: artifact, queryEngine: engine, appRegistry: registry, kvStore: null,
      ensureAppProvisioned: provisioned, broadcast: () => undefined,
      queryBodyLimit: bodyLimit({ maxSize: 1_000_000 }), dataBodyLimit: bodyLimit({ maxSize: 1024 }),
      logUnexpectedJsonParseFailure: console.error,
    });

    const index = await readFile(join(artifact, "index.html"), "utf8");
    const signed = await buildAppDomainProxyResponse({
      ...runtime, upstream: new Response(index),
      responseHeaders: new Headers({ "content-type": "text/html" }), path: "/apps/whiteboard/",
    });
    const html = await signed.text();
    const host = hostPage(injectBridgeIntoAppHtml(html, "whiteboard", {}, origin + prefix));
    const sharedHost = hostPage(injectBridgeIntoAppHtml(html, "whiteboard", {}, origin + prefix, undefined, undefined, true), true);

    const context = await browser.newContext({ acceptDownloads: true, viewport: { width: 1320, height: 860 } });
    await context.grantPermissions(["clipboard-read", "clipboard-write"], { origin });
    let gatewayCanSave = false;
    let sharedBoardId: string | undefined;
    const recentBridgeActions: string[] = [];
    await context.route("**/*", async (route) => {
      const url = new URL(route.request().url());
      if (url.origin !== origin) return route.abort();
      if (url.pathname === "/host") return route.fulfill({ contentType: "text/html", body: host });
      if (url.pathname === "/shared-host") return route.fulfill({ contentType: "text/html", body: sharedHost });
      if (url.pathname === "/device-draft-store.js") return route.fulfill({ contentType: "application/javascript", body: storeChunk.code });
      if (url.pathname === "/shared-whiteboard-query.js") return route.fulfill({ contentType: "application/javascript", body: sharedQueryChunk.code });
      if (url.pathname.startsWith(sharedFixturePrefix)) {
        if (!sharedBoardId || route.request().method() !== "GET") return route.fulfill({ status: 403 });
        const board = await engine.findOne("whiteboard", "scenes", sharedBoardId);
        if (!board) return route.fulfill({ status: 404 });
        const revision = (board.revision as { token: string }).token;
        if (url.pathname === sharedFixturePrefix) return route.fulfill({ json: {
          id: board.id, name: board.name, doc: board.doc, revision, canEdit: false,
        } });
        if (url.searchParams.get("revision") !== revision) return route.fulfill({ status: 409 });
        const [asset] = await engine.find("whiteboard", "assets", { filter: {
          board_id: sharedBoardId, file_id: url.pathname.slice(`${sharedFixturePrefix}/assets/`.length),
        } });
        return asset ? route.fulfill({ json: { dataUrl: asset.data_url } }) : route.fulfill({ status: 404 });
      }
      if (url.pathname === "/api/bridge/query") {
        if (recentBridgeActions.length === 12) recentBridgeActions.shift();
        recentBridgeActions.push(JSON.parse(route.request().postData() ?? "{}").action);
        const request = prepareAppBridgeFetch("whiteboard", url.pathname, {
          method: route.request().method(), body: route.request().postData(),
        });
        if (!gatewayCanSave && JSON.parse(String(request.init.body)).action === "saveWhiteboardScene") {
          return route.fulfill({ status: 503, contentType: "application/json", body: '{"error":"offline fixture"}' });
        }
        const response = await gateway.request(request.url, request.init);
        return route.fulfill({ status: response.status, contentType: "application/json", body: await response.text() });
      }
      const token = url.searchParams.get("matrix_asset_token");
      const headers = new Headers({ "access-control-allow-origin": "null", "access-control-allow-credentials": "true" });
      const authorized = verifyAppAssetRouteToken({
        token, expectedSlug: "whiteboard", expectedHandle: runtime.handle,
        expectedRuntimeSlot: runtime.runtimeSlot, platformSecret: runtime.platformSecret,
      });
      if (!url.pathname.startsWith(prefix) || !authorized) return route.fulfill({ status: 401, headers: Object.fromEntries(headers) });
      const path = url.pathname.slice(prefix.length);
      headers.set("content-type", contentTypes[extname(path)] ?? "application/octet-stream");
      const response = await buildAppDomainProxyResponse({
        ...runtime, upstream: new Response(await readFile(join(artifact, path))),
        responseHeaders: headers, path: `/apps/whiteboard/${path}`, assetRouteToken: token,
      });
      return route.fulfill({ headers: Object.fromEntries(response.headers), status: response.status, body: Buffer.from(await response.arrayBuffer()) });
    });

    const page = await context.newPage();
    page.setDefaultTimeout(20_000);
    page.on("console", (message) => {
      if (message.type() === "warning" && message.text().startsWith("[whiteboard]")) console.warn(message.text());
    });
    await page.goto(origin + "/host");
    const frame = page.frameLocator('iframe[title="Whiteboard"]');
    const canvas = frame.locator("canvas.interactive");
    await canvas.waitFor();
    await page.evaluate(async () => {
      const canvas = document.createElement("canvas");
      canvas.width = 80;
      canvas.height = 60;
      const context = canvas.getContext("2d")!;
      context.fillStyle = "#d83062";
      context.fillRect(0, 0, 80, 60);
      const png = await new Promise<Blob>((resolve, reject) => canvas.toBlob((blob) => {
        if (blob) resolve(blob);
        else reject(new Error("Whiteboard fixture could not encode its test image"));
      }));
      await navigator.clipboard.write([new ClipboardItem({ "image/png": png })]);
    });
    await canvas.click({ position: { x: 360, y: 300 } });
    await page.keyboard.press("Control+v");
    await frame.getByText("Saved on this device", { exact: true }).waitFor();
    const [beforeRetry] = await engine.find("whiteboard", "scenes");
    expect(beforeRetry.doc).toMatchObject({ version: 1, elements: [] });
    await page.reload();
    await frame.getByRole("button", { name: "Imported sketches", exact: true }).click();
    await frame.getByRole("button", { name: "Recover Imported sketches", exact: true }).click();
    await frame.getByText("Saved on this device", { exact: true }).waitFor();
    gatewayCanSave = true;
    await frame.getByRole("button", { name: "Retry save", exact: true }).click();
    await frame.getByText("Saved", { exact: true }).waitFor();
    await expect.poll(() => page.evaluate(() => {
      const host = window as Window & { requestFixtureWhiteboardDraft(input: unknown): Promise<unknown> };
      return host.requestFixtureWhiteboardDraft({ action: "list" });
    })).toEqual({ drafts: [] });

    const [asset] = await engine.find("whiteboard", "assets");
    const [board] = await engine.find("whiteboard", "scenes");
    expect(board.doc).toMatchObject({ version: 2, elements: [{ type: "image", fileId: asset.file_id }] });
    expect(asset.data_url).toMatch(/^data:image\/png;base64,/);
    await canvas.click({ position: { x: 580, y: 325 } });
    await page.keyboard.press("r");
    const bounds = await canvas.boundingBox();
    expect(bounds).not.toBeNull();
    await page.mouse.move(bounds!.x + 620, bounds!.y + 360);
    await page.mouse.down();
    await page.mouse.move(bounds!.x + 730, bounds!.y + 445, { steps: 5 });
    await page.mouse.up();
    await expect.poll(async () => (await engine.findOne("whiteboard", "scenes", board.id as string))?.doc)
      .toMatchObject({ elements: expect.arrayContaining([expect.objectContaining({ type: "rectangle" })]) });
    await frame.getByText("Saved", { exact: true }).waitFor();

    await frame.getByRole("button", { name: "New board", exact: true }).click();
    try {
      await frame.getByRole("button", { name: "Untitled board", exact: true }).waitFor();
    } catch (cause) {
      console.warn("Whiteboard fixture board switch", await frame.locator(".wb-studio__bar, .wb-studio__error").allTextContents(), recentBridgeActions);
      throw cause;
    }
    await page.goto(origin + "/host?reopen=1", { waitUntil: "domcontentloaded" });
    await frame.getByRole("button", { name: "Untitled board", exact: true }).click();
    await frame.getByRole("button", { name: "Imported sketches", exact: true }).click();

    await expect.poll(async () => frame.locator("canvas.excalidraw__canvas.static").evaluate((node) => {
      const canvas = node as HTMLCanvasElement;
      const pixels = canvas.getContext("2d")!.getImageData(0, 0, canvas.width, canvas.height).data;
      for (let offset = 0; offset < pixels.length; offset += 4) {
        if (pixels[offset] === 216 && pixels[offset + 1] === 48 && pixels[offset + 2] === 98 && pixels[offset + 3] === 255) return true;
      }
      return false;
    })).toBe(true);

    await page.keyboard.press("Escape");
    await frame.getByTestId("main-menu-trigger").click();
    await frame.getByText("Export image...", { exact: true }).click();
    const pngDownload = page.waitForEvent("download");
    await frame.getByRole("button", { name: "Export to PNG" }).click();
    const png = await readFile(await (await pngDownload).path());
    expect(png.subarray(0, 8).toString("hex")).toBe("89504e470d0a1a0a");
    const containsImage = await page.evaluate(async (data) => {
      const image = new Image();
      image.src = data;
      await image.decode();
      const canvas = document.createElement("canvas");
      canvas.width = image.width;
      canvas.height = image.height;
      const context = canvas.getContext("2d")!;
      context.drawImage(image, 0, 0);
      const pixels = context.getImageData(0, 0, canvas.width, canvas.height).data;
      return pixels.some((red, offset) => offset % 4 === 0 && red === 216 && pixels[offset + 1] === 48 && pixels[offset + 2] === 98);
    }, `data:image/png;base64,${png.toString("base64")}`);
    expect(containsImage).toBe(true);
    const svgDownload = page.waitForEvent("download");
    await frame.getByRole("button", { name: "Export to SVG" }).click();
    const svg = await readFile(await (await svgDownload).path(), "utf8");
    expect(svg).toContain("<svg");
    expect(svg).toContain("data:image/png;base64,");
    await frame.getByRole("button", { name: "Export to SVG" }).press("Escape");

    await frame.getByTestId("main-menu-trigger").click();
    const downloading = page.waitForEvent("download");
    await frame.getByText("Download editable board", { exact: true }).click();
    const download = await downloading;
    const editable = await readFile(await download.path());
    const scene = JSON.parse(editable.toString("utf8"));
    expect(download.suggestedFilename()).toBe("Imported sketches.excalidraw");
    expect(scene.elements[0]).toMatchObject({ type: "image", fileId: asset.file_id });
    expect(scene.files[asset.file_id as string].dataURL).toBe(asset.data_url);

    await frame.getByTestId("main-menu-trigger").click();
    const opening = page.waitForEvent("filechooser");
    await frame.getByText("Import as new board", { exact: true }).click();
    await (await opening).setFiles({ name: "Roundtrip.excalidraw", mimeType: "application/json", buffer: editable });
    await frame.getByRole("button", { name: "Roundtrip", exact: true }).waitFor();
    const [copy] = await engine.find("whiteboard", "scenes", { filter: { name: "Roundtrip" } });
    expect(copy.doc).toMatchObject({ elements: [expect.objectContaining({ type: "image", fileId: asset.file_id }), expect.objectContaining({ type: "rectangle" })] });
    await expect(engine.find("whiteboard", "assets", { filter: { board_id: copy.id as string } }))
      .resolves.toEqual([expect.objectContaining({ file_id: asset.file_id, data_url: asset.data_url })]);
    await page.evaluate(() => navigator.clipboard.writeText("before Whiteboard image export"));
    await frame.getByTestId("main-menu-trigger").click();
    await frame.getByText("Export image...", { exact: true }).click();
    await frame.getByRole("button", { name: "Copy PNG to clipboard" }).click();
    await expect.poll(() => page.evaluate(async () => {
      const clipboard = await navigator.clipboard.read();
      return clipboard.some((item) => item.types.includes("image/png"));
    })).toBe(true);
    sharedBoardId = copy.id as string;
    await page.goto(origin + "/shared-host");
    await frame.getByText("View only", { exact: true }).waitFor();
    await expect(frame.getByRole("button", { name: "Insert image" }).count()).resolves.toBe(0);
    await frame.getByText("Roundtrip", { exact: true }).waitFor();
    const visibleImage = await frame.locator("canvas.excalidraw__canvas.static").evaluate((node) => {
      const drawing = node as HTMLCanvasElement;
      const pixels = drawing.getContext("2d")!.getImageData(0, 0, drawing.width, drawing.height).data;
      return pixels.some((red, offset) => offset % 4 === 0 && red === 216 && pixels[offset + 1] === 48 && pixels[offset + 2] === 98);
    });
    expect(visibleImage).toBe(true);
  } finally {
    await browser?.close();
    await db.destroy();
    await rm(artifact, { recursive: true, force: true });
  }
}, 180_000);
