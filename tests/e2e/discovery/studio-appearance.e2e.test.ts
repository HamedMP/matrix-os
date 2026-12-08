import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { readFile } from "node:fs/promises";
import { createRequire } from "node:module";
import { resolve } from "node:path";
import { expect, it } from "vitest";
import { DiscoverySidebarGroup } from "../../../packages/ui/src/discovery/sidebar/DiscoverySidebarGroup.js";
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
