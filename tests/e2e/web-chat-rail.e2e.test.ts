import { createRequire } from "node:module";
import { readFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import { buildBrowserFixture } from "./fixtures/build-browser-fixture";
import { compile } from "@tailwindcss/node";
import { Scanner } from "@tailwindcss/oxide";
import { afterAll, beforeAll, expect, it } from "vitest";
import type { Browser } from "playwright";
const root = resolve(__dirname, "../..");
const shellRequire = createRequire(join(root, "shell/package.json"));
const { chromium } = createRequire(join(root, "packages/mcp-browser/package.json"))("playwright") as typeof import("playwright");
let browser: Browser, script: string, css: string;
beforeAll(async () => {
  const result = await buildBrowserFixture({ absWorkingDir: root, entryPoints: ["tests/e2e/fixtures/web-chat-rail.tsx"], bundle: true, write: false,
    outfile: "entry.js", format: "iife", platform: "browser", jsx: "automatic", loader: { ".css": "empty" },
    alias: { "@": join(root, "shell/src") }, define: { "process.env.NODE_ENV": '"test"', "process.env": "{}" },
    plugins: [{ name: "react-dedupe", setup(builder) {
      builder.onResolve({ filter: /^react(?:-dom)?(?:\/.*)?$/ }, args => ({ path: shellRequire.resolve(args.path) }));
    } }] });
  script = result.outputFiles.find(file => file.path.endsWith(".js"))!.text;
  const tw = await compile('@import "tailwindcss";', { base: root, onDependency() {} });
  const sources = ["shell/src/components/chat", "shell/src/components/ui"].map(base => ({ base: join(root, base), pattern: "**/*.tsx", negated: false }));
  css = tw.build(new Scanner({ sources }).scan()) + await readFile(join(root, "packages/ui/src/chat-agents/chat-agents.css"), "utf8");
  browser = await chromium.launch({ headless: true, executablePath: process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE });
}, 60_000);
afterAll(async () => { await browser?.close(); });

it("lines up every top row of the Web Chat sidebar", async () => {
  const page = await browser.newPage({ viewport: { width: 400, height: 500 } });
  try {
    await page.route("**/*", route => route.abort());
    await page.setContent(`<html><style>${css}body{margin:0;font-family:Arial}</style><div id="root"></div></html>`);
    await page.addScriptTag({ content: script });
    await page.getByRole("button", { name: "Agents", exact: true }).waitFor();
    const rows = await page.locator('[data-rail="desktop"] button[aria-label]:not([aria-label^="Expand"]):not([aria-label^="Add"]), [data-rail="desktop"] button[title="New chat"], [data-rail="desktop"] button:has-text("Shared with me")').evaluateAll(buttons => buttons.map(button => {
      const label = [...button.childNodes].find(node => node.textContent?.trim() && !(node instanceof SVGElement))!;
      const range = document.createRange(); range.selectNodeContents(label);
      return { name: button.getAttribute("aria-label") ?? button.textContent!.trim(), icon: button.querySelector("svg")!.getBoundingClientRect().left, label: range.getBoundingClientRect().left };
    }));
    expect(rows.map(row => row.name)).toEqual(["New chat", "Search chats", "Shared with me", "Schedules", "Agents"]);
    for (const row of rows) {
      expect(Math.abs(row.icon - rows[0]!.icon), `${row.name} icon`).toBeLessThanOrEqual(0.5);
      expect(Math.abs(row.label - rows[0]!.label), `${row.name} label`).toBeLessThanOrEqual(0.5);
    }
    // On a phone the row shares its line with the close button and must not pass the drawer's edge.
    const drawer = (await page.locator('[data-rail="mobile"]').boundingBox())!;
    const buttons = await page.locator('[data-rail="mobile"] button').evaluateAll(nodes => nodes.map(node => node.getBoundingClientRect().toJSON() as { left: number; right: number }));
    expect(buttons).toHaveLength(2);
    expect(buttons[0]!.right).toBeLessThanOrEqual(buttons[1]!.left);
    expect(buttons[1]!.right).toBeLessThanOrEqual(drawer.x + drawer.width);
  } finally { await page.close(); }
}, 30_000);
