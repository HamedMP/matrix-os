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
import { Button } from "../../../packages/ui/src/Button.js";
import { InterviewWizard } from "../../../packages/ui/src/discovery/interviews/InterviewWizard.js";
import type { DiscoveryClient } from "../../../packages/ui/src/discovery/client/discovery-client.js";
import { defaultInterviewDraft } from "../../../packages/contracts/src/discovery/interview.js";
import { ShellLayout } from "../../../packages/ui/src/studio/shell/ShellLayout.js";

const root = resolve(__dirname, "../../..");
const { chromium } = createRequire(resolve(root, "shell/package.json"))("@playwright/test") as typeof import("@playwright/test");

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

it("keeps the Home actions inside a narrow Web Desktop window in a wide browser", async () => {
  const css = await readFile(resolve(root, "packages/ui/src/discovery/discovery.css"), "utf8");
  const nav = renderToStaticMarkup(createElement(DiscoverySidebarGroup, { title: "Discovery", counts: null, active: "programmes", onSelect: () => undefined }));
  const actions = ["Share report", "New interview", "New programme"]
    .map((label) => renderToStaticMarkup(createElement(Button, { size: "sm", variant: "outline" }, label))).join("");
  const browser = await chromium.launch({
    headless: true,
    ...(process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE ? { executablePath: process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE } : {}),
  });
  try {
    const page = await browser.newPage({ viewport: { width: 1440, height: 900 }, reducedMotion: "reduce" });
    // The smallest Web Desktop window (useWindowManager min width 320) in a desktop-width browser.
    await page.setContent(`<html><style>*{box-sizing:border-box}${css}</style><div style="width:320px;height:600px"><div class="mdisc-frame"><div class="mdisc-root"><aside class="mdisc-aside">${nav}</aside><main class="mdisc-main"><header class="mdisc-header"><h2>Finance ops discovery</h2><span class="mdisc-muted">Week 1 of 4 · 1 team · Runs on Main computer</span><div class="mdisc-header-actions mdisc-push">${actions}</div></header></main></div></div></div></html>`);
    for (const name of ["Share report", "New interview", "New programme"]) {
      const box = (await page.getByRole("button", { name }).boundingBox())!;
      expect(box.x).toBeGreaterThanOrEqual(0);
      expect(box.x + box.width).toBeLessThanOrEqual(320);
    }
    expect(await page.locator(".mdisc-main").evaluate(node => node.getBoundingClientRect().width)).toBeGreaterThanOrEqual(280);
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

/** Renders `body` inside a Discover frame of `width` px, in a browser `viewport` px wide. */
async function narrowPage(viewport: number, width: number, body: string) {
  const css = await readFile(resolve(root, "packages/ui/src/discovery/discovery.css"), "utf8");
  const browser = await chromium.launch({
    headless: true,
    ...(process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE ? { executablePath: process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE } : {}),
  });
  const page = await browser.newPage({ viewport: { width: viewport, height: 800 }, reducedMotion: "reduce" });
  await page.setContent(`<html><style>*{box-sizing:border-box}body{margin:0}${css}</style><div style="width:${width}px;height:700px"><div class="mdisc-frame"><div class="mdisc-root"><main class="mdisc-main"><div class="mdisc-scroll">${body}</div></main></div></div></div></html>`);
  return { page, close: () => browser.close() };
}

it("keeps invitation progress (R5) on a second row in an 800px window", async () => {
  // InviteManager's row: who, progress line, status pill.
  const { page, close } = await narrowPage(1440, 800, `<ul class="mdisc-invitations"><li><span class="mdisc-rabbit-text"><strong>Sam Lee</strong><span class="mdisc-muted">Finance</span></span><span class="mdisc-muted">Paused at topic 2 · reminded yesterday</span><span class="mdisc-pill">Paused</span></li></ul>`);
  try {
    const progress = page.getByText("Paused at topic 2 · reminded yesterday");
    expect(await progress.isVisible()).toBe(true);
    const row = (await page.locator(".mdisc-invitations li").boundingBox())!;
    const box = (await progress.boundingBox())!;
    expect(box.x + box.width).toBeLessThanOrEqual(row.x + row.width);
  } finally {
    await close();
  }
});

it("keeps the /talk transcript line editor inside a 320px phone", async () => {
  // TranscriptReview's line while editing: speaker, inline form, edited pill slot, icon slot.
  const { page, close } = await narrowPage(320, 320, `<div class="mdisc-review"><div class="mdisc-review-main"><ol class="mdisc-card mdisc-review-lines"><li><span class="mdisc-muted">You</span><form class="mdisc-inline-add"><input aria-label="Edit your answer" value="We reconcile invoices by hand every Friday"><button type="submit" class="mdisc-button">Save</button><button type="button" class="mdisc-button">Cancel</button></form><span></span><span></span></li></ol></div></div>`);
  try {
    const line = page.locator(".mdisc-review-lines li");
    expect(await line.evaluate((node) => node.scrollWidth <= node.clientWidth)).toBe(true);
    const cancel = (await page.getByRole("button", { name: "Cancel" }).boundingBox())!;
    expect(cancel.x + cancel.width).toBeLessThanOrEqual(320);
    expect((await page.getByRole("textbox", { name: "Edit your answer" }).boundingBox())!.width).toBeGreaterThanOrEqual(160);
    expect(await page.locator(".mdisc-scroll").evaluate((node) => node.scrollWidth <= node.clientWidth)).toBe(true);
  } finally {
    await close();
  }
});

it("keeps a narrow pane from scrolling sideways when Share report focuses the Report tab", async () => {
  const tabs = ["Projects", "Automations library", "Readiness", "Playbooks", "Maturity", "Report"]
    .map((label) => `<button type="button" role="tab" aria-selected="${label === "Report"}">${label}</button>`).join("");
  const { page, close } = await narrowPage(1440, 320, `<div class="mdisc-results"><div class="mdisc-tabs" role="tablist" aria-label="Adoption">${tabs}</div><p>Report</p></div>`);
  try {
    await page.getByRole("tab", { name: "Report" }).focus();
    expect(await page.locator(".mdisc-scroll").evaluate((node) => node.scrollLeft)).toBe(0);
    expect(await page.locator(".mdisc-scroll").evaluate((node) => node.scrollWidth <= node.clientWidth)).toBe(true);
  } finally {
    await close();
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
