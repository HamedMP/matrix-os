// @vitest-environment jsdom
import React from "react";
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { readFile } from "node:fs/promises";
import { createRequire } from "node:module";
import { resolve } from "node:path";
import type { Browser, Page } from "playwright";
import { afterAll, afterEach, beforeAll, expect, it } from "vitest";
import { Folder, ListChecks } from "lucide-react";
import { SourceControlView } from "../../../packages/ui/src/source-control/SourceControlView";
import { SourceControlChangesPanel } from "../../../packages/ui/src/source-control/SourceControlChangesPanel";
import { createFixtureSourceControlPort, SOURCE_CONTROL_PANEL_FIXTURE_STATUS } from "../../../packages/ui/src/source-control/source-control-port";
import { registerRightPanelTab, rightPanelTabs } from "../../../packages/ui/src/studio/registry/registries";
import { RightPanelHost } from "../../../packages/ui/src/studio/shell/RightPanelHost";

const root = resolve(__dirname, "../../..");
const { chromium } = createRequire(resolve(root, "packages/mcp-browser/package.json"))("playwright") as typeof import("playwright");
/** Set to a directory to save Light/Dark captures for visual QA against the Figma frames. */
const shots = process.env.SOURCE_CONTROL_SHOTS_DIR;

let browser: Browser;
let css: string;
beforeAll(async () => {
  const stylesheets = [
    "packages/brand/src/studio/tokens.css",
    "packages/ui/src/studio/studio.css",
    "packages/ui/src/studio/shell/shell.css",
    "packages/ui/src/source-control/source-control.css",
  ];
  css = (await Promise.all(stylesheets.map((file) => readFile(resolve(root, file), "utf8"))))
    .map((sheet) => sheet.replace(/^@import[^;]+;$/gm, "")).join("\n");
  browser = await chromium.launch({ executablePath: process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE });
});
afterAll(async () => { await browser?.close(); });
afterEach(() => { cleanup(); rightPanelTabs.clear(); });

async function openPage(markup: string, theme: "light" | "dark", width: number, height: number): Promise<Page> {
  const page = await browser.newPage({ viewport: { width, height } });
  await page.setContent(`<!doctype html><html data-studio-v2 data-studio-theme="${theme}"><head><style>${css}
    *, *::before, *::after { box-sizing: border-box; } html, body { margin: 0; height: 100%; } .st-right-panel { height: 100%; } #root { height: 100%; } .st-root { height: 100%; background: var(--studio-surface-base); }</style></head>
    <body><div id="root" class="st-root">${markup}</div></body></html>`);
  return page;
}

const style = (page: Page, selector: string, property: "backgroundColor" | "color") => page.locator(selector).first()
  .evaluate((element, key) => getComputedStyle(element)[key], property);
const token = (page: Page, name: string) => page.locator("#root").evaluate((element, key) => {
  const probe = document.createElement("span");
  probe.style.color = `var(${key})`;
  element.appendChild(probe);
  const value = getComputedStyle(probe).color;
  probe.remove();
  return value;
}, name);

// Fault: the diff or panel keeps one palette, so Dark shows light rows (or the reverse) and added/removed lines blur together.
it.each(["light", "dark"] as const)("draws 3h.1 Source control with Studio's %s diff and surface tokens", async (theme) => {
  const { container } = render(React.createElement(SourceControlView, { port: createFixtureSourceControlPort() }));
  await screen.findByRole("region", { name: "Diff of packages/gateway/src/terminal/reconnect.ts" });
  await waitFor(() => expect(container.querySelector(".st-sc-line[data-kind='add']")).toBeTruthy());
  const message = "fix(terminal): wait for close before reconnecting";
  act(() => { fireEvent.change(screen.getByRole("textbox", { name: "Commit message" }), { target: { value: message } }); });
  const page = await openPage(container.innerHTML, theme, 1132, 832);
  try {
    await page.locator("textarea").fill(message);
    expect(await style(page, ".st-sc-line[data-kind='add']", "backgroundColor")).toBe(await page.locator("#root").evaluate((element) => {
      const probe = document.createElement("span");
      probe.style.backgroundColor = "var(--studio-diff-add-bg)";
      element.appendChild(probe);
      return getComputedStyle(probe).backgroundColor;
    }));
    expect(await style(page, ".st-sc-line[data-kind='del']", "color")).toBe(await token(page, "--studio-diff-del-fg"));
    expect(await style(page, ".st-sc-line[data-kind='add']", "color")).toBe(await token(page, "--studio-diff-add-fg"));
    expect(await style(page, ".st-sc-card-path", "color")).toBe(await token(page, "--studio-text-primary"));
    expect(await style(page, ".st-sc-status[data-status='M']", "color")).toBe(await token(page, "--studio-tint-text-info"));
    if (shots) await page.screenshot({ path: resolve(shots, `3h-1-${theme}.png`) });
  } finally {
    await page.close();
  }
});

it.each(["light", "dark"] as const)("draws the 83.7 right-panel Changes tab with Studio's %s tokens", async (theme) => {
  registerRightPanelTab({ id: "files", label: "Files", icon: Folder, order: 10, component: () => null });
  registerRightPanelTab({ id: "changes", label: "Changes 3", icon: Folder, order: 20,
    component: () => React.createElement(SourceControlChangesPanel, { port: createFixtureSourceControlPort({ status: SOURCE_CONTROL_PANEL_FIXTURE_STATUS }) }) });
  registerRightPanelTab({ id: "tests", label: "Tests & CI", icon: ListChecks, order: 30, component: () => null });
  const { container } = render(React.createElement(RightPanelHost, {
    tabId: "changes", onTabChange() {}, width: 380, isFlagOn: () => true,
    context: { computerId: "local", projectPath: null, activeTab: null, openFile() {} },
  }));
  await screen.findByText("fix-ci · 2 ahead of main");
  const message = "Wait for close before reconnecting";
  act(() => { fireEvent.change(screen.getByRole("textbox", { name: "Commit message" }), { target: { value: message } }); });
  const page = await openPage(container.innerHTML, theme, 380, 832);
  try {
    await page.locator("input[aria-label='Commit message']").fill(message);
    expect(await style(page, ".st-sc-panel", "backgroundColor")).toBe(await page.locator("#root").evaluate((element) => getComputedStyle(element).backgroundColor));
    expect(await style(page, ".st-sc-add", "color")).toBe(await token(page, "--studio-diff-add-fg"));
    expect(await style(page, ".st-sc-status[data-status='A']", "color")).toBe(await token(page, "--studio-tint-text-done"));
    expect(await style(page, ".st-sc-panel-branch-text", "color")).toBe(await token(page, "--studio-text-primary"));
    if (shots) await page.screenshot({ path: resolve(shots, `83-7-${theme}.png`) });
  } finally {
    await page.close();
  }
});

// Reference crops of the live Figma exports (FIGMA_LIVE_DIR), the same areas as the captures above.
const figmaDir = process.env.FIGMA_LIVE_DIR;
it.runIf(Boolean(shots && figmaDir))("saves the matching Figma crops for comparison", async () => {
  const crops = [
    { file: "3052-14429.png", out: "3h-1-figma.png", clip: { x: 301, y: 43, width: 1132, height: 832 } },
    { file: "3246-204282.png", out: "83-7-figma.png", clip: { x: 1053, y: 43, width: 380, height: 832 } },
  ];
  for (const crop of crops) {
    const png = await readFile(resolve(figmaDir!, crop.file));
    const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
    try {
      await page.setContent(`<body style="margin:0"><img src="data:image/png;base64,${png.toString("base64")}" style="display:block"></body>`);
      await page.screenshot({ path: resolve(shots!, crop.out), clip: crop.clip });
    } finally {
      await page.close();
    }
  }
});
