import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { readFile } from "node:fs/promises";
import { createRequire } from "node:module";
import { resolve } from "node:path";
import type { Browser } from "playwright";
import { afterAll, beforeAll, expect, it, vi } from "vitest";
import { SharedChatComposer } from "../../../desktop/src/renderer/src/features/chat/SharedChatComposer";
import { SharedChatSurface } from "../../../desktop/src/renderer/src/features/chat/SharedChatSurface";
import { ChatNewChatContent } from "../../../packages/ui/src/chat/new-chat/ChatNewChatContent";

vi.mock("../../../desktop/src/renderer/src/features/chat/use-desktop-studio-v2-chat", () => ({
  useDesktopStudioV2Chat: () => true,
}));
vi.mock("../../../desktop/src/renderer/src/features/chat/DesktopSpeechInputControl", () => ({
  useConnectedDesktopSpeechInput: () => undefined,
}));

const root = resolve(__dirname, "../../..");
const { chromium } = createRequire(resolve(root, "packages/mcp-browser/package.json"))("playwright") as typeof import("playwright");

let browser: Browser;
let css: string;
beforeAll(async () => {
  const stylesheets = [
    "desktop/src/renderer/src/design/tokens.css",
    "packages/brand/src/studio/tokens.css",
    "packages/ui/src/chat/composer/chat-composer.css",
  ];
  css = (await Promise.all(stylesheets.map((file) => readFile(resolve(root, file), "utf8")))).join("\n");
  browser = await chromium.launch({ executablePath: process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE });
});
afterAll(async () => { await browser?.close(); });

// Fault: Chat inherits the Desktop palette while its tab background follows Studio, making dark text unreadable.
it.each(["light", "dark"] as const)("uses Studio's %s palette for the Chat background, heading, prompt and placeholder", async (theme) => {
  const composer = React.createElement(SharedChatComposer, {
    value: "", onChange() {}, onSubmit() {}, busy: false, selection: null,
    catalog: { revision: "test", drivers: [], instances: [] }, onSelectionChange() {}, instanceLocked: false,
  });
  const markup = renderToStaticMarkup(React.createElement(SharedChatSurface, {
    ariaLabel: "Global Chat", children: React.createElement(ChatNewChatContent, {
      logo: null, studio: {}, layout: "wide", composer, onSelect() {},
    }),
  }));
  const otherTheme = theme === "dark" ? "light" : "dark";
  const page = await browser.newPage();
  try {
    await page.setContent(`<!doctype html><html data-theme="${otherTheme}" data-studio-v2 data-studio-theme="${theme}"><head><style>${css}</style></head>
      <body style="background:var(--studio-surface-base)"><div id="palette" style="background:var(--studio-surface-base);color:var(--studio-text-primary)"><span style="background:var(--studio-surface-raised);color:var(--studio-text-faint)"></span></div>${markup}</body></html>`);
    const palette = page.locator("#palette");
    const style = (selector: string, property: "backgroundColor" | "color") => page.locator(selector)
      .evaluate((element, key) => getComputedStyle(element)[key], property);
    const background = await palette.evaluate((element) => getComputedStyle(element).backgroundColor);
    const ink = await palette.evaluate((element) => getComputedStyle(element).color);
    const placeholderInk = await style("#palette span", "color");
    expect(await style("h1", "color")).toBe(ink);
    expect(await style("[data-slot=shared-chat-surface]", "backgroundColor")).toBe(background);
    expect(await style(".prompt-card", "backgroundColor")).toBe(await style("#palette span", "backgroundColor"));
    expect(await style("[data-slot=prompt-input-placeholder]", "color")).toBe(placeholderInk);
  } finally {
    await page.close();
  }
});
