#!/usr/bin/env node
// Capture the renderer as a plain web page at 1440x900 for Figma comparison.
//
//   node scripts/capture.mjs <route> <light|dark> <out.png> [--wait <ms>] [--click <selector>]...
//
//   <route>   path + query, e.g. "/" or "/?fixture=figma&rail=agents" (theme is added for you)
//   env STUDIO_WEB_URL=http://127.0.0.1:53xx   reuse a running `bun run dev:web` server
//   env STUDIO_WEB_PORT=53xx                   port for the temporary server (default: first free 5300-5399)
//
// Starts a temporary Vite server (proxying Matrix paths to the dev door :4781) unless
// STUDIO_WEB_URL is set, takes one screenshot with headless Chromium, then stops everything.
import { mkdirSync } from "node:fs";
import net from "node:net";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const [route, mode, out, ...rest] = process.argv.slice(2);
if (!route || !["light", "dark"].includes(mode ?? "") || !out) {
  console.error("usage: node scripts/capture.mjs <route> <light|dark> <out.png> [--wait <ms>] [--click <selector>]...");
  process.exit(2);
}
let waitMs = 600;
let fullPage = false;
let ready = null;
// Steps run in order: --click <selector> clicks, --press <keys> presses (Playwright names, e.g. "Meta+k", "Escape").
// --full captures the whole scrollable page; --ready <selector> overrides what "loaded" means.
const steps = [];
for (let i = 0; i < rest.length; i += 2) {
  if (rest[i] === "--wait") waitMs = Number(rest[i + 1]);
  else if (rest[i] === "--full") { fullPage = true; i -= 1; }
  else if (rest[i] === "--ready") ready = rest[i + 1];
  else if (rest[i] === "--click" || rest[i] === "--press") steps.push([rest[i].slice(2), rest[i + 1]]);
  else { console.error(`unknown option ${rest[i]}`); process.exit(2); }
}

const free = (port) => new Promise((done) => {
  const server = net.createServer().once("error", () => done(false)).once("listening", () => server.close(() => done(true)));
  server.listen(port, "127.0.0.1");
});
async function pickPort() {
  if (process.env.STUDIO_WEB_PORT) return Number(process.env.STUDIO_WEB_PORT);
  for (let port = 5300; port <= 5399; port += 1) if (await free(port)) return port;
  throw new Error("no free port in 5300-5399");
}

let server = null;
let base = process.env.STUDIO_WEB_URL?.replace(/\/+$/, "");
if (!base) {
  const port = await pickPort();
  const { createServer } = await import("vite");
  server = await createServer({ configFile: resolve(root, "vite.web.config.ts"), root: resolve(root, "src/renderer"), server: { port, strictPort: true, host: "127.0.0.1" }, logLevel: "warn" });
  await server.listen();
  base = `http://127.0.0.1:${port}`;
}

const { chromium } = await import("@playwright/test");
const browser = await chromium.launch({ headless: true });
try {
  const page = await browser.newPage({ viewport: { width: 1440, height: 900 }, deviceScaleFactor: 1, reducedMotion: "reduce", colorScheme: mode });
  page.on("pageerror", (error) => console.error("[page error]", error.message));
  const url = new URL(route, base);
  url.searchParams.set("theme", mode);
  // The first load after a config change can be interrupted by Vite's dependency re-optimization reload: retry once.
  for (let attempt = 1; ; attempt += 1) {
    try {
      await page.goto(url.href, { waitUntil: "load", timeout: 60_000 });
      // The app shell is ready when its status bar renders; the design-system gallery when its boards do.
      await page.waitForSelector(ready ?? (url.pathname.includes("gallery") ? "main section" : "footer[aria-label=Status]"), { timeout: 30_000 });
      break;
    } catch (error) {
      if (attempt >= 2) throw error;
      console.error(`[capture] load failed (${error.message.split("\n")[0]}), retrying`);
    }
  }
  await page.evaluate(() => document.fonts.ready);
  for (const [kind, value] of steps) {
    if (kind === "click") await page.click(value);
    else await page.keyboard.press(value);
    await page.waitForTimeout(150);
  }
  await page.waitForTimeout(waitMs);
  mkdirSync(dirname(resolve(out)), { recursive: true });
  if (fullPage) {
    // The gallery scrolls inside its root; let the document grow so the whole page is captured.
    await page.addStyleTag({ content: "html,body,#root{height:auto!important;overflow:visible!important} #root>div{height:auto!important;overflow:visible!important}" });
  }
  await page.screenshot({ path: resolve(out), fullPage });
  console.log(`captured ${url.pathname}${url.search} -> ${resolve(out)}`);
} finally {
  await browser.close();
  await server?.close();
}
