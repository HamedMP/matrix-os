import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { readFile } from "node:fs/promises";
import { createRequire } from "node:module";
import { resolve } from "node:path";
import { expect, it } from "vitest";
import { DiscoverySidebarGroup } from "../../../packages/ui/src/discovery/sidebar/DiscoverySidebarGroup.js";
import { TopOpportunities } from "../../../packages/ui/src/discovery/home/TopOpportunities.js";
import { CreateProgrammeDialog } from "../../../packages/ui/src/discovery/home/CreateProgrammeDialog.js";
import { DiscoveryStudioContext } from "../../../packages/ui/src/discovery/primitives/studio-context.js";
import { ShellLayout } from "../../../packages/ui/src/studio/shell/ShellLayout.js";

const root = resolve(__dirname, "../../..");
const { chromium } = createRequire(resolve(root, "shell/package.json"))("@playwright/test") as typeof import("@playwright/test");

it("updates the hosted Discover palette and keeps a single navigation visible", async () => {
  const css = await Promise.all([
    "packages/brand/src/studio/tokens.css",
    "packages/ui/src/studio/shell/shell.css",
    "packages/ui/src/discovery/discovery.css",
  ].map((file) => readFile(resolve(root, file), "utf8")));
  const nav = { title: "Discovery", counts: null, active: "programmes", onSelect: () => undefined } as const;
  // The DiscoverApp renderer test verifies these tab classes with the real gateway.
  const markup = renderToStaticMarkup(createElement(ShellLayout, {
    titlebar: null, rail: null, statusBar: null, sidebarWidth: 260, sidebarCollapsed: false,
    sidebar: createElement(DiscoverySidebarGroup, { ...nav, rail: true }),
    main: createElement("div", { className: "mdisc-root mdisc-studio" },
      createElement("aside", { className: "mdisc-aside" }, createElement(DiscoverySidebarGroup, nav)),
      createElement("main", { className: "mdisc-main" }, "Finance ops discovery")),
  }));
  const browser = await chromium.launch({
    ...(process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE ? { executablePath: process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE } : {}),
    headless: true,
  });

  try {
    const page = await browser.newPage({ viewport: { width: 1440, height: 900 }, colorScheme: "light" });
    await page.setContent(`<html data-studio-v2 data-studio-theme="light"><style>*{box-sizing:border-box}html,body{height:100%;margin:0}html{--background:#fff;--card:#fff;--foreground:#111}${css.join("\n")}</style>${markup}</html>`);
    const surface = page.locator(".mdisc-studio .mdisc-main");
    const rail = page.locator(".mdisc-rail-nav");
    const inline = page.locator(".mdisc-studio .mdisc-aside");
    expect(await rail.isVisible()).toBe(true);
    expect(await inline.isVisible()).toBe(false);
    expect(await surface.evaluate((el) => getComputedStyle(el).backgroundColor)).toBe("rgb(255, 255, 255)");

    await page.evaluate(() => document.documentElement.setAttribute("data-studio-theme", "dark"));
    expect(await surface.evaluate((el) => getComputedStyle(el).backgroundColor)).toBe("rgb(12, 12, 12)");
    expect(await rail.evaluate((el) => getComputedStyle(el).color)).toBe("rgb(240, 240, 240)");

    await page.locator(".st-shell").evaluate((el) => el.setAttribute("data-sidebar", "collapsed"));
    expect(await rail.isVisible()).toBe(false);
    expect(await inline.isVisible()).toBe(true);
  } finally {
    await browser.close();
  }
});

it("keeps opportunity evidence, impact and effort visible in a compact Studio pane", async () => {
  const css = await Promise.all(["packages/ui/src/studio/studio.css", "packages/ui/src/discovery/discovery.css"]
    .map(file => readFile(resolve(root, file), "utf8")));
  const list = renderToStaticMarkup(createElement(TopOpportunities, {
    programmeId: "p1",
    onOpen: () => undefined,
    items: [{ id: "o1", rank: 1, title: "Invoice matching", teams: ["Finance"], sources: [{ kind: "interviews", count: 4 }, { kind: "responses", count: 9 }],
      impact: "high", effort: "low", hoursPerWeek: 12, href: { view: "opportunities", programmeId: "p1" } }],
  }));
  const browser = await chromium.launch({
    headless: true,
    ...(process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE ? { executablePath: process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE } : {}),
  });
  try {
    // A compact Studio pane in a wide window, and a narrow Web Desktop window.
    for (const [viewport, markup] of [
      [{ width: 1280, height: 800 }, `<html data-studio-v2><style>*{box-sizing:border-box}${css.join("\n")}</style><div class="mdisc-root mdisc-studio" style="width:700px"><div class="mdisc-main">${list}</div></div></html>`],
      [{ width: 700, height: 800 }, `<html><style>*{box-sizing:border-box}${css.join("\n")}</style><div class="mdisc-root"><div class="mdisc-main">${list}</div></div></html>`],
    ] as const) {
    const page = await browser.newPage({ viewport, reducedMotion: "reduce" });
    await page.setContent(markup);
    expect(await page.locator(".mdisc-main").evaluate(node => node.getBoundingClientRect().width)).toBeLessThanOrEqual(700);
    const row = page.locator(".mdisc-opp");
    for (const name of ["4 interviews", "High impact", "Low effort"]) {
      const item = row.getByText(name, { exact: true });
      expect(await item.isVisible()).toBe(true);
    }
    expect(await row.evaluate(node => node.scrollWidth <= node.clientWidth)).toBe(true);
    const rowBox = (await row.boundingBox())!;
    const pill = (await row.getByText("Low effort", { exact: true }).boundingBox())!;
    expect(pill.x + pill.width).toBeLessThanOrEqual(rowBox.x + rowBox.width);
    await page.close();
    }
  } finally {
    await browser.close();
  }
});

it("keeps the Studio programme dialog footer reachable in a short, narrow viewport", async () => {
  const css = await Promise.all(["packages/ui/src/studio/studio.css", "packages/ui/src/discovery/discovery.css"]
    .map(file => readFile(resolve(root, file), "utf8")));
  const dialog = renderToStaticMarkup(createElement(DiscoveryStudioContext, { value: true },
    createElement(CreateProgrammeDialog, { open: true, hostLabel: "Main computer", busy: false, error: null, onClose: () => undefined, onCreate: () => undefined })));
  const browser = await chromium.launch({
    headless: true,
    ...(process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE ? { executablePath: process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE } : {}),
  });
  try {
    const page = await browser.newPage({ viewport: { width: 360, height: 280 }, reducedMotion: "reduce" });
    await page.setContent(`<html data-studio-v2><style>*{box-sizing:border-box}${css.join("\n")}</style><main class="mdisc-studio">${dialog}</main></html>`);
    await page.locator("dialog").evaluate(node => node.showModal());
    const panel = page.locator(".mdisc-dialog");
    const box = await panel.boundingBox();
    expect(box!.height).toBeLessThanOrEqual(280);
    expect(await panel.evaluate(node => node.scrollWidth <= node.clientWidth)).toBe(true);
    const footer = page.getByRole("button", { name: "Cancel" });
    await footer.focus();
    const rect = await footer.boundingBox();
    expect(rect!.y).toBeGreaterThanOrEqual(0);
    expect(rect!.y + rect!.height).toBeLessThanOrEqual(280);
  } finally {
    await browser.close();
  }
});
