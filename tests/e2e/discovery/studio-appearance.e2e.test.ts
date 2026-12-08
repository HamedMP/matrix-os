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
import { InterviewWizard } from "../../../packages/ui/src/discovery/interviews/InterviewWizard.js";
import type { DiscoveryClient } from "../../../packages/ui/src/discovery/client/discovery-client.js";
import { defaultInterviewDraft } from "../../../packages/contracts/src/discovery/interview.js";
import { ShellLayout } from "../../../packages/ui/src/studio/shell/ShellLayout.js";
import { StatusPill } from "../../../packages/ui/src/discovery/primitives/StatusPill.js";
import { contrastRatio, getThemeChrome } from "../../../packages/brand/src/themes/index.js";
import { chromeToSemanticVars } from "../../../packages/brand/src/themes/desktop-theme.js";

const root = resolve(__dirname, "../../..");
const { chromium } = createRequire(resolve(root, "shell/package.json"))("@playwright/test") as typeof import("@playwright/test");

it("keeps Discover status foregrounds readable in Light and Dark", async () => {
  const [discoveryCss, webCss, studioTokens, sharedCss, studioCss] = await Promise.all([
    "packages/ui/src/discovery/discovery.css", "shell/src/app/theme-defaults.css", "packages/brand/src/studio/tokens.css",
    "packages/ui/src/styles.css", "packages/ui/src/studio/studio.css",
  ].map((file) => readFile(resolve(root, file), "utf8")));
  const pills = (["success", "warning", "danger"] as const).map((tone) =>
    renderToStaticMarkup(createElement(StatusPill, { tone, children: tone }))).join("");
  const glyph = '<svg width="14" height="14" viewBox="0 0 14 14"><path d="M2 7l3 3 6-6" fill="none" stroke="currentColor"/></svg>';
  const states = `${pills}<p class="mdisc-error">Reply could not be saved.</p>
    <ol class="mdisc-steps"><li class="mdisc-step-done">${glyph} Setup complete</li></ol>
    <span class="mdisc-success-icon">${glyph}</span>
    <p class="mdisc-topic-done">${glyph} Topic complete</p>
    <p class="mdisc-topic-current">${glyph} Current topic</p>`;
  const selectors = [
    ".mdisc-pill-success", ".mdisc-pill-warning", ".mdisc-pill-danger", ".mdisc-error",
    ".mdisc-step-done svg", ".mdisc-success-icon", ".mdisc-topic-done svg", ".mdisc-topic-current svg",
  ];
  const browser = await chromium.launch({
    headless: true,
    ...(process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE ? { executablePath: process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE } : {}),
  });
  try {
    const page = await browser.newPage();
    for (const mode of ["light", "dark"] as const) {
      const desktopVars = Object.entries(chromeToSemanticVars(getThemeChrome("matrix", mode)))
        .map(([name, value]) => `${name}:${value}`).join(";");
      for (const [host, attributes, styles, classes] of [
        ["Web", `data-theme="${mode}"`, webCss, ""],
        ["Electron", "", `:root{${desktopVars}}`, ""],
        ["Studio", `data-studio-v2 data-studio-theme="${mode}"`, studioTokens, "mdisc-studio"],
      ]) {
        const dialog = renderToStaticMarkup(createElement(DiscoveryStudioContext, { value: host === "Studio" },
          createElement(CreateProgrammeDialog, {
            open: true, hostLabel: "Main computer", busy: false, error: "Could not create the programme.",
            onClose: () => undefined, onCreate: () => undefined,
          })));
        await page.setContent(`<html ${attributes}><style>${sharedCss}\n${styles}\n${studioCss}\n${discoveryCss}</style>
          <div class="mdisc-root ${classes}"><div class="mdisc-card">${states}</div>${dialog}</div></html>`);
        await page.locator("dialog").evaluate(node => node.showModal());
        expect(await page.getByRole("alert").isVisible()).toBe(true);
        const colors = await page.evaluate((targets) => {
          const sample = document.createElement("canvas").getContext("2d")!;
          function pixel(...layers: string[]) {
            sample.clearRect(0, 0, 1, 1);
            for (const layer of layers) {
              sample.fillStyle = layer;
              sample.fillRect(0, 0, 1, 1);
            }
            return "#" + [...sample.getImageData(0, 0, 1, 1).data.slice(0, 3)]
              .map((channel) => channel.toString(16).padStart(2, "0")).join("");
          }
          return targets.map((selector) => {
            const element = document.querySelector(selector)!;
            const surface = getComputedStyle(element.closest(".mdisc-card, .matrix-dialog")!).backgroundColor;
            const style = getComputedStyle(element);
            return { selector, foreground: pixel(style.color), background: pixel(surface, style.backgroundColor) };
          });
        }, [...selectors, ".matrix-dialog .mdisc-error", ".matrix-dialog-title", ".matrix-dialog .mdisc-muted"]);
        for (const { selector, foreground, background } of colors) {
          expect.soft(contrastRatio(foreground, background), `${host} ${mode} ${selector}`).toBeGreaterThanOrEqual(4.5);
        }
      }
    }
  } finally {
    await browser.close();
  }
});

it("updates the hosted Discover palette for the tab and the Team navigation portaled into its slot", async () => {
  const css = await Promise.all([
    "packages/brand/src/studio/tokens.css",
    "packages/ui/src/studio/shell/shell.css",
    "packages/ui/src/discovery/discovery.css",
  ].map((file) => readFile(resolve(root, file), "utf8")));
  const nav = { title: "Discovery", counts: null, active: "programmes", onSelect: () => undefined } as const;
  // The active tab's own navigation portaled into DiscoverTeamSlot's element (the Home renderer
  // test covers the portal, collapse and tab switching against the real gateway).
  const markup = renderToStaticMarkup(createElement(ShellLayout, {
    titlebar: null, rail: null, statusBar: null, sidebarWidth: 260, sidebarCollapsed: false,
    sidebar: createElement("div", { className: "mdisc-team-slot mdisc-rail-nav" }, createElement(DiscoverySidebarGroup, nav)),
    main: createElement("div", { className: "mdisc-root mdisc-studio" },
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
    const rail = page.locator(".mdisc-team-slot .mdisc-nav");
    const row = rail.getByRole("button", { name: /^Programmes/ });
    expect(await rail.isVisible()).toBe(true);
    expect(await surface.evaluate((el) => getComputedStyle(el).backgroundColor)).toBe("rgb(255, 255, 255)");
    // Studio rail rows: 28px rows on the selected sidebar token.
    expect(await row.evaluate((el) => getComputedStyle(el).height)).toBe("28px");
    expect(await row.evaluate((el) => getComputedStyle(el).backgroundColor)).toBe("rgb(229, 229, 229)");

    await page.evaluate(() => document.documentElement.setAttribute("data-studio-theme", "dark"));
    expect(await surface.evaluate((el) => getComputedStyle(el).backgroundColor)).toBe("rgb(12, 12, 12)");
    expect(await rail.evaluate((el) => getComputedStyle(el).color)).toBe("rgb(240, 240, 240)");
    expect(await row.evaluate((el) => getComputedStyle(el).backgroundColor)).toBe("rgb(44, 44, 44)");
  } finally {
    await browser.close();
  }
});

it("lays the interview wizard out in one column in a narrow Web Desktop window", async () => {
  const css = await readFile(resolve(root, "packages/ui/src/discovery/discovery.css"), "utf8");
  const wizard = renderToStaticMarkup(createElement(InterviewWizard, {
    client: {} as DiscoveryClient, programmeId: "p1", teams: ["Finance"],
    initial: { interview: null, draft: defaultInterviewDraft(["Finance"]) },
    onSaved: () => undefined, onPublished: () => undefined, onDetached: () => undefined, onClose: () => undefined,
  }));
  const browser = await chromium.launch({
    headless: true,
    ...(process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE ? { executablePath: process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE } : {}),
  });
  try {
    const page = await browser.newPage({ viewport: { width: 1440, height: 900 }, reducedMotion: "reduce" });
    await page.setContent(`<html><style>*{box-sizing:border-box}${css}</style><div style="width:320px;height:700px"><div class="mdisc-frame"><div class="mdisc-root"><main class="mdisc-main"><div class="mdisc-scroll">${wizard}</div></main></div></div></div></html>`);
    const grid = page.locator(".mdisc-wizard-grid");
    // One column: the side column (interviewer, privacy) stacks below the main form.
    const [main, side] = await grid.evaluate((node) => [...node.children].map((child) => child.getBoundingClientRect()).map(({ top, bottom }) => ({ top, bottom })));
    expect(side!.top).toBeGreaterThanOrEqual(main!.bottom);
    expect(await grid.evaluate((node) => node.scrollWidth <= node.clientWidth)).toBe(true);
    expect((await page.getByRole("textbox", { name: "Title" }).boundingBox())!.width).toBeGreaterThanOrEqual(200);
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
    // A compact Studio pane, and a narrow Web Desktop window, both in a wide browser.
    for (const [viewport, markup] of [
      [{ width: 1280, height: 800 }, `<html data-studio-v2><style>*{box-sizing:border-box}${css.join("\n")}</style><div class="mdisc-frame" style="width:700px"><div class="mdisc-root mdisc-studio"><div class="mdisc-main">${list}</div></div></div></html>`],
      [{ width: 1280, height: 800 }, `<html><style>*{box-sizing:border-box}${css.join("\n")}</style><div class="mdisc-frame" style="width:700px"><div class="mdisc-root"><div class="mdisc-main">${list}</div></div></div></html>`],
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
