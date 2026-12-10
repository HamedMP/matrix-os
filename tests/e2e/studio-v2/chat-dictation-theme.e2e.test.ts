// @vitest-environment jsdom
import React, { useState } from "react";
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { readFile } from "node:fs/promises";
import { createRequire } from "node:module";
import { resolve } from "node:path";
import type { Browser, Page } from "playwright";
import { afterAll, afterEach, beforeAll, expect, it, vi } from "vitest";

vi.mock("../../../desktop/src/renderer/src/features/chat/use-desktop-studio-v2-chat", () => ({ useDesktopStudioV2Chat: () => true }));
vi.mock("../../../desktop/src/renderer/src/features/studio/use-desktop-studio-flags", () => ({ useDesktopFlagLookup: () => () => true }));
vi.mock("../../../desktop/src/renderer/src/features/chat/DesktopSpeechInputControl", () => ({ useConnectedDesktopSpeechInput: () => undefined }));

const { SharedChatComposer } = await import("../../../desktop/src/renderer/src/features/chat/SharedChatComposer");

const root = resolve(__dirname, "../../..");
const { chromium } = createRequire(resolve(root, "packages/mcp-browser/package.json"))("playwright") as typeof import("playwright");
/** Set to a directory to save Light/Dark captures for visual QA against Figma 18.2 (`3081:32079`). */
const shots = process.env.CHAT_DICTATION_SHOTS_DIR;
/** Optional compiled utility CSS (e.g. a shell build's Tailwind bundle) so the capture lays out like the app. */
const utilityCss = process.env.CHAT_DICTATION_UTILITY_CSS;

let browser: Browser;
let css: string;
beforeAll(async () => {
  const stylesheets = [
    ...(utilityCss ? [utilityCss] : []),
    "desktop/src/renderer/src/design/tokens.css",
    "packages/brand/src/studio/tokens.css",
    "packages/ui/src/studio/studio.css",
    "packages/ui/src/chat/composer/chat-composer.css",
    "packages/ui/src/speech/chat-dictation.css",
  ];
  css = (await Promise.all(stylesheets.map((file) => readFile(resolve(root, file), "utf8"))))
    .map((sheet) => sheet.replace(/^@import[^;]+;$/gm, "")).join("\n");
  browser = await chromium.launch({ executablePath: process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE });
});
afterAll(async () => { await browser?.close(); });
afterEach(() => { cleanup(); vi.useRealTimers(); });

function Composer() {
  const [value, setValue] = useState("");
  return React.createElement("section", null, React.createElement(SharedChatComposer, {
    value, onChange: setValue, onSubmit() {}, busy: false, selection: null,
    catalog: { revision: "test", drivers: [], instances: [] }, onSelectionChange() {}, instanceLocked: false,
  }));
}

const token = (page: Page, name: string, property: "color" | "backgroundColor") => page.locator("#root").evaluate((element, [key, prop]) => {
  const probe = document.createElement("span");
  probe.style[prop as "color"] = `var(${key})`;
  element.appendChild(probe);
  const value = getComputedStyle(probe)[prop as "color"];
  probe.remove();
  return value;
}, [name, property] as const);
const style = (page: Page, selector: string, property: "color" | "backgroundColor") => page.locator(selector).first()
  .evaluate((element, key) => getComputedStyle(element)[key], property);

// Fault: the listening pill keeps one palette, so Dark shows light-theme ink (or the reverse).
it.each(["light", "dark"] as const)("draws 18.2's idle mic and listening pill with Studio's %s tokens", async (theme) => {
  vi.useFakeTimers();
  const { container } = render(React.createElement(React.Fragment, null, React.createElement(Composer), React.createElement(Composer)));
  const listening = screen.getAllByRole("textbox", { name: "Message chat" })[1]!;
  fireEvent.keyDown(listening, { key: "e", code: "KeyE", ctrlKey: true });
  act(() => vi.advanceTimersByTime(7000));
  expect(screen.getByText("Listening · 0:07")).toBeTruthy();
  const markup = container.innerHTML;
  vi.useRealTimers();
  const page = await browser.newPage({ viewport: { width: 760, height: 300 } });
  try {
    await page.setContent(`<!doctype html><html data-studio-v2 data-theme="${theme}" data-studio-theme="${theme}"><head><style>${css}
      *, *::before, *::after { box-sizing: border-box; } body { margin: 0; background: var(--studio-surface-base); font-family: system-ui, sans-serif; }
      #root { display: grid; gap: 40px; padding: 20px; } [hidden] { display: none !important; }</style></head>
      <body><div id="root" class="st-root">${markup}</div></body></html>`);
    expect(await style(page, ".st-chat-dictation-transcript", "color")).toBe(await token(page, "--studio-text-primary", "color"));
    expect(await style(page, ".st-chat-dictation-time", "color")).toBe(await token(page, "--studio-tint-text-failed", "color"));
    expect(await style(page, ".st-chat-dictation-mic", "backgroundColor")).toBe(await token(page, "--studio-tint-failed", "backgroundColor"));
    expect(await page.locator("[aria-label='Start dictation']").count()).toBe(1);
    // Fault: Send leaves the listening row for a row of its own under the pill (18.2 has it end the row).
    const row = await page.locator(".prompt-card").nth(1).evaluate((card) => {
      const box = (element: Element | null) => element!.getBoundingClientRect();
      const sends = card.querySelectorAll("[aria-label='Send']");
      const controls = box(card.querySelector(".st-chat-dictation-controls"));
      const send = box(sends[0] ?? null);
      return { sends: sends.length, offCenter: Math.abs(controls.top + controls.height / 2 - (send.top + send.height / 2)),
        afterControls: send.left >= controls.right, edge: box(card).right - send.right };
    });
    expect(row).toMatchObject({ sends: 1, afterControls: true });
    expect(row.offCenter).toBeLessThanOrEqual(1);
    expect(row.edge).toBeLessThanOrEqual(16);
    if (shots) await page.screenshot({ path: resolve(shots, `18-2-${theme}.png`) });
  } finally {
    await page.close();
  }
});
