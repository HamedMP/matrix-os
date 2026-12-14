// Discover layout journeys in a real browser: the production DiscoverApp (bundled from source)
// against the real gateway routes on PGlite, inside fixed-size clipping hosts like a Web Desktop
// window or a Studio pane, driven with real clicks and wheel scrolling.
import { randomBytes } from "node:crypto";
import { readFile } from "node:fs/promises";
import type { AddressInfo } from "node:net";
import { createRequire } from "node:module";
import { resolve } from "node:path";
import { Hono } from "hono";
import { serve, type ServerType } from "@hono/node-server";
import { build } from "esbuild";
import { afterAll, beforeAll, expect, it } from "vitest";
import type { Browser, Page } from "@playwright/test";
import { defaultInterviewDraft } from "../../../packages/contracts/src/discovery/interview.js";
import { startDiscovery, type DiscoveryRuntime } from "../../../packages/gateway/src/startup/discovery.js";
import { hostKeyFromBytes } from "../../../packages/gateway/src/discovery/host-key.js";
import { createTestDb, headerActor, staticGate } from "../../gateway/discovery/helpers.js";
import { mountPublicRelay, respondentRelaySecret } from "./fixtures/public-relay.js";
import { buildWebWindowStyles, isolateDiscoverWindow } from "./fixtures/web-window-bundle.js";

const root = resolve(__dirname, "../../..");
const { chromium } = createRequire(resolve(root, "shell/package.json"))("@playwright/test") as typeof import("@playwright/test");

let handle: Awaited<ReturnType<typeof createTestDb>>;
let runtime: DiscoveryRuntime;
let server: ServerType;
let origin: string;
let browser: Browser;
let programmeId: string;
const spacedTitle = "A very long programme title for the quarterly accounts payable automation review";
const unbrokenTitle = "ProgrammeReference".repeat(6);
const findingStatement = "InvoiceReference".repeat(16);
const opportunityTitle = "Automate supplier reconciliation and exception routing";
const unbrokenOpportunityTitle = "SupplierReconciliationReference".repeat(4);
let publicRelay: Awaited<ReturnType<typeof mountPublicRelay>>;

beforeAll(async () => {
  handle = await createTestDb();
  runtime = await startDiscovery({
    kysely: handle.db, ownerId: "owner_1", hostLabel: "Main computer", gate: staticGate("all"), resolveActor: headerActor, workerIntervalMs: 0,
    hostKey: hostKeyFromBytes(randomBytes(32)), mailer: { sendInvite: async () => undefined }, relaySecret: respondentRelaySecret,
  });
  // The newest programme opens by default: create the long-titled one first.
  await runtime.programmes!.create("owner_1", { title: spacedTitle, teams: ["Finance"], weeks: 4 });
  await runtime.programmes!.create("owner_1", { title: unbrokenTitle, teams: ["Finance"], weeks: 4 });
  programmeId = (await runtime.programmes!.create("owner_1", { title: "Finance ops discovery", teams: ["Finance"], weeks: 6 })).programme.id;
  const draft = { ...defaultInterviewDraft(["Finance"]), title: "How we pay suppliers", goals: ["Find manual steps"], topics: [{ id: "t1", title: "Invoices", required: true, questions: ["How do invoices reach you?"] }] };
  const interview = await runtime.interviews!.publish(programmeId, (await runtime.interviews!.create(programmeId, "owner_1", draft)).id, 1);
  await handle.db.insertInto("discovery_findings").values({
    id: `dfn_${"a".repeat(26)}`, programme_id: programmeId, interview_id: interview.id, key: "invoice-reference",
    kind: "step", statement: findingStatement, importance: "key", status: "confirmed", mention_count: 3, updated_at: new Date(),
  }).execute();

  const bundle = await build({
    entryPoints: [resolve(__dirname, "fixtures/discover-page.tsx")],
    bundle: true, write: false, outdir: resolve(__dirname, "fixtures/.out"), entryNames: "app", format: "esm", platform: "browser", jsx: "automatic", logLevel: "error",
    loader: { ".svg": "dataurl", ".png": "dataurl", ".woff2": "dataurl" },
    tsconfig: resolve(root, "shell/tsconfig.json"),
    plugins: [isolateDiscoverWindow()],
    define: { "process.env.NODE_ENV": "\"production\"", "process.env": "{}" },
  });
  const css = (await Promise.all([
    "packages/brand/src/studio/tokens.css", "packages/ui/src/studio/studio.css", "packages/ui/src/discovery/discovery.css",
  ].map((file) => readFile(resolve(root, file), "utf8")))).join("\n");
  const webWindowCss = await buildWebWindowStyles(root);
  const app = new Hono();
  app.route("/api/discovery", runtime.routes);
  app.route("/", runtime.relayRoutes);
  publicRelay = await mountPublicRelay(app, programmeId, interview.id, () => origin);
  const output = (ext: string) => bundle.outputFiles.find((file) => file.path.endsWith(`app.${ext}`))?.text ?? "";
  app.get("/app.js", (c) => c.body(output("js"), 200, { "content-type": "text/javascript" }));
  const document = (studio: boolean, webWindow = false) => `<!doctype html><html${studio ? " data-studio-v2 data-studio-theme=\"light\"" : ""}><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><style>*{box-sizing:border-box}body{margin:0}${webWindow ? webWindowCss : ""}\n${css}\n${output("css")}</style></head><body><div id="root"></div><script type="module" src="/app.js"></script></body></html>`;
  app.get("/", (c) => c.html(document(c.req.query("studio") === "1", c.req.query("host") !== undefined)));
  app.get("/talk/:slug", (c) => c.html(document(false)));
  for (const title of [opportunityTitle, unbrokenOpportunityTitle]) {
    const opportunity = await app.request(`/api/discovery/programmes/${programmeId}/ideas`, {
      method: "POST", headers: { "content-type": "application/json", "x-test-actor": "admin" },
      body: JSON.stringify({ title, problem: "Manual routing", teams: ["Finance"], impact: 3, effort: 1, hoursPerWeek: 99, valuePerYear: null, setupCost: null, risks: [], assumption: "", findingIds: [] }),
    });
    expect(opportunity.status).toBe(201);
  }
  server = serve({ fetch: app.fetch, port: 0, hostname: "127.0.0.1" });
  await new Promise<void>((done) => server.once("listening", () => done()));
  origin = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;

  // One person invited through the real route, so the Invite tab has a progress line.
  const invite = await fetch(`${origin}/api/discovery/programmes/${programmeId}/interviews/${interview.id}/invitations`, {
    method: "POST", headers: { "content-type": "application/json", "x-test-actor": "admin" },
    body: JSON.stringify({ people: [{ kind: "external", email: "sam@example.com", displayName: "Sam Lee", roleLabel: "Accounts payable", teamLabel: "Finance" }] }),
    signal: AbortSignal.timeout(10_000),
  });
  expect(`${invite.status} ${await invite.text()}`).toMatch(/^2\d\d /);
  browser = await chromium.launch({
    headless: true,
    ...(process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE ? { executablePath: process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE } : {}),
  });
}, 120_000);

afterAll(async () => {
  await browser?.close();
  await new Promise<void>((done) => (server ? server.close(() => done()) : done()));
  await publicRelay?.close();
  await runtime?.close();
  await handle?.destroy();
});

async function open(query: string): Promise<Page> {
  const page = await browser.newPage({ viewport: { width: 1440, height: 900 }, reducedMotion: "reduce" });
  page.on("pageerror", (error) => console.error("Discovery fixture failed", error));
  await page.setExtraHTTPHeaders({ "x-test-actor": "admin" });
  await page.goto(`${origin}/?${query}`);
  return page;
}

async function hostBox(page: Page) {
  return (await page.locator(".discover-host").boundingBox())!;
}

/** Wheel-scroll the pane until `target` is inside the host, or give up after `steps`. */
async function wheelTo(page: Page, target: ReturnType<Page["getByRole"]>, steps = 20) {
  const host = await hostBox(page);
  const viewport = (await page.locator(".mdisc-scroll").boundingBox())!;
  const top = Math.max(host.y, viewport.y);
  const bottom = Math.min(host.y + host.height, viewport.y + viewport.height);
  expect(bottom).toBeGreaterThan(top);
  await page.mouse.move(viewport.x + viewport.width / 2, (top + bottom) / 2);
  for (let i = 0; i < steps; i += 1) {
    const box = await target.boundingBox();
    if (box && box.y >= top - 0.5 && box.y + box.height <= bottom + 0.5) return box;
    const delta = box ? Math.max(-200, Math.min(200, Math.floor(box.y - top - 2))) : 200;
    await page.mouse.wheel(0, delta);
    await page.waitForTimeout(50);
  }
  return target.boundingBox();
}

it("reaches every New interview field by scrolling in a short, narrow Web window", async () => {
  const page = await open("w=800&h=500");
  try {
    await page.getByRole("button", { name: "New interview" }).click();
    await expect.poll(() => page.getByRole("list", { name: "Steps" }).isVisible()).toBe(true);
    const host = await hostBox(page);
    const main = (await page.locator(".mdisc-main").boundingBox())!;
    expect(main.y + main.height).toBeLessThanOrEqual(host.y + host.height + 0.5);
    const last = page.getByRole("button", { name: "Publish" });
    expect(await last.isVisible()).toBe(true);
    // The Privacy card is the last section of the wizard's side column.
    const privacy = page.getByRole("heading", { name: /Privacy/ });
    const box = (await wheelTo(page, privacy))!;
    expect(box.y + box.height).toBeLessThanOrEqual(host.y + host.height);
  } finally {
    await page.close();
  }
});

it("shows the focused Title after New interview from a scrolled Home", async () => {
  const page = await open("w=1000&h=420");
  try {
    await expect.poll(() => page.locator(".mdisc-header h2").isVisible()).toBe(true);
    const host = await hostBox(page);
    await page.mouse.move(host.x + host.width / 2, host.y + host.height - 40);
    await page.mouse.wheel(0, 2000);
    await expect.poll(() => page.locator(".mdisc-scroll").evaluate((node) => node.scrollTop)).toBeGreaterThan(0);
    await page.getByRole("button", { name: "New interview" }).click();
    const title = page.getByRole("textbox", { name: "Title" });
    await expect.poll(() => title.evaluate((node) => node === document.activeElement)).toBe(true);
    const box = (await title.boundingBox())!;
    expect(box.y).toBeGreaterThanOrEqual(host.y);
    expect(box.y + box.height).toBeLessThanOrEqual(host.y + host.height);
  } finally {
    await page.close();
  }
});

it.each(["desktop", "canvas"])("reaches Home and its actions through a minimum-size Web %s window", async (presentation) => {
  const page = await open(`w=320&h=200&host=${presentation}`);
  try {
    const programme = page.getByRole("combobox", { name: "Program" });
    await programme.selectOption({ label: spacedTitle });
    const header = page.getByRole("heading", { name: spacedTitle, exact: true });
    await header.waitFor();
    const window = page.locator(presentation === "desktop" ? "[data-window-id='discover']" : "[data-canvas-window]");
    expect(await window.locator("[data-builtin-surface='__discover__']").count()).toBe(1);
    const viewport = page.locator(".mdisc-scroll");
    expect(await header.evaluate((node) => node.closest(".mdisc-scroll") !== null)).toBe(true);
    const action = page.getByRole("button", { name: "New interview", exact: true });
    const actionBox = (await wheelTo(page, action))!;
    const clip = (await viewport.boundingBox())!;
    expect(actionBox.y).toBeGreaterThanOrEqual(clip.y - 0.5);
    expect(actionBox.y + actionBox.height).toBeLessThanOrEqual(clip.y + clip.height + 0.5);
    const evidence = page.getByRole("heading", { name: "Top opportunities" });
    const box = (await wheelTo(page, evidence))!;
    const host = await hostBox(page);
    expect(box.y + box.height).toBeLessThanOrEqual(host.y + host.height);
    expect(await viewport.evaluate((node) => node.scrollTop)).toBeGreaterThan(0);

    await action.click();
    const title = page.getByRole("textbox", { name: "Title" });
    await expect.poll(() => title.evaluate((node) => node === document.activeElement)).toBe(true);
    const titleBox = (await title.boundingBox())!;
    expect.soft(titleBox.y).toBeGreaterThanOrEqual(clip.y);
    expect.soft(titleBox.y + titleBox.height).toBeLessThanOrEqual(clip.y + clip.height);
    expect.soft(await viewport.evaluate((node) => node.scrollWidth <= node.clientWidth + 1)).toBe(true);

    await page.getByRole("button", { name: /^Programs/ }).click();
    await page.getByRole("button", { name: "Share report", exact: true }).click();
    const reportTab = page.getByRole("tab", { name: "Report", exact: true });
    await expect.poll(() => reportTab.evaluate((node) => node === document.activeElement)).toBe(true);
    const tabBox = (await reportTab.boundingBox())!;
    expect(tabBox.y).toBeGreaterThanOrEqual(clip.y);
    expect(tabBox.y + tabBox.height).toBeLessThanOrEqual(clip.y + clip.height);
  } finally {
    await page.close();
  }
});

it("keeps a saved report and its actions inside a 320px Web window", async () => {
  const page = await open("host=desktop&w=320&h=420");
  try {
    // The smallest Web Desktop window (useWindowManager min width 320) keeps every header action.
    const header = page.locator(".mdisc-header");
    await expect.poll(() => header.isVisible()).toBe(true);
    const host = await hostBox(page);
    for (const name of ["Share report", "New interview", "New program"]) {
      const box = (await header.getByRole("button", { name }).boundingBox())!;
      expect(box.x).toBeGreaterThanOrEqual(host.x);
      expect(box.x + box.width).toBeLessThanOrEqual(host.x + host.width);
    }
    await page.getByRole("button", { name: "Share report" }).click();
    await page.getByRole("button", { name: "Create report v1" }).click();
    const finding = page.getByRole("article", { name: "Report v1" }).getByText(findingStatement, { exact: false });
    await finding.waitFor();
    expect(await finding.evaluate((node) => node.scrollWidth <= node.clientWidth + 1)).toBe(true);
    const pdf = page.getByRole("link", { name: /Download PDF/ }).or(page.getByRole("button", { name: /Download PDF/ }));
    await expect.poll(() => pdf.first().isVisible()).toBe(true);
    expect(await page.locator(".mdisc-scroll").evaluate((node) => node.scrollLeft)).toBe(0);
    expect(await page.locator(".mdisc-scroll").evaluate((node) => node.scrollWidth <= node.clientWidth)).toBe(true);
    for (const action of [pdf.first(), page.getByRole("button", { name: /Copy link/ })]) {
      const box = (await action.boundingBox())!;
      expect(box.x + box.width).toBeLessThanOrEqual(host.x + host.width);
    }
    await page.getByRole("link", { name: "Summary", exact: true }).click();
    const summary = page.getByRole("heading", { name: "Summary", exact: true });
    expect(await summary.evaluate((node) => {
      const { x, y, height } = node.getBoundingClientRect();
      return document.elementFromPoint(x + 2, y + height / 2)?.closest("h3") === node;
    })).toBe(true);
  } finally {
    await page.close();
  }
});

it("keeps a populated opportunity title above its hours and Automate action at 320px", async () => {
  const page = await open("w=320&h=700");
  try {
    const row = page.locator(".mdisc-opp").filter({ hasText: opportunityTitle });
    await row.waitFor();
    const title = (await row.getByRole("button", { name: new RegExp(opportunityTitle) }).boundingBox())!;
    const automate = (await row.getByRole("button", { name: "Automate", exact: true }).boundingBox())!;
    const hours = (await row.getByText("≈ 99 h/week").boundingBox())!;
    expect(title.width).toBeGreaterThanOrEqual(150);
    expect(Math.min(automate.y, hours.y)).toBeGreaterThanOrEqual(title.y + title.height);
    expect(await row.evaluate((node) => node.scrollWidth <= node.clientWidth + 1)).toBe(true);
  } finally {
    await page.close();
  }
});

it("gives opportunity titles a real column in a Studio pane (Figma 78.1)", async () => {
  // The Figma 78.1 tab content area is 1132 × 832; titles there sit on one line beside the chips.
  const page = await open("studio=1&w=1132&h=832");
  try {
    const row = page.locator(".mdisc-opp").filter({ hasText: opportunityTitle });
    await row.waitFor();
    const title = row.getByRole("button", { name: new RegExp(opportunityTitle) });
    // Font-independent: the title track wins over the evidence chips (glyph widths vary by host font).
    const box = (await title.boundingBox())!;
    const chips = (await row.locator(".mdisc-chips").boundingBox())!;
    expect(box.width).toBeGreaterThanOrEqual(240);
    expect(box.width).toBeGreaterThanOrEqual(chips.width);
    // Figma 78.1 sets opportunity titles in medium weight, not bold.
    expect(await title.locator("strong").evaluate((node) => getComputedStyle(node).fontWeight)).toBe("500");
  } finally {
    await page.close();
  }
});

it("wraps an unbroken opportunity title in a 500px Web window", async () => {
  const page = await open("host=desktop&w=500&h=700");
  try {
    const row = page.locator(".mdisc-opp").filter({ hasText: unbrokenOpportunityTitle });
    await row.waitFor();
    const title = row.getByRole("button", { name: new RegExp(unbrokenOpportunityTitle) });
    expect(await title.evaluate((node) => node.scrollWidth <= node.clientWidth + 1)).toBe(true);
    expect(await row.evaluate((node) => node.scrollWidth <= node.clientWidth + 1)).toBe(true);
  } finally {
    await page.close();
  }
});

it("keeps each invitee's progress (R5) visible in an 800px Web window", async () => {
  const page = await open("w=800&h=700");
  try {
    await page.getByRole("button", { name: /^Interviews/ }).first().click();
    await page.getByRole("button", { name: /How we pay suppliers/ }).first().click();
    await page.getByRole("tab", { name: /Invite/ }).click();
    const row = page.locator(".mdisc-invitations li").filter({ hasText: "Sam Lee" });
    await expect.poll(() => row.isVisible()).toBe(true);
    const progress = row.getByText(/^Invited /);
    expect(await progress.isVisible()).toBe(true);
    const rowBox = (await row.boundingBox())!;
    const box = (await progress.boundingBox())!;
    expect(box.x + box.width).toBeLessThanOrEqual(rowBox.x + rowBox.width);
  } finally {
    await page.close();
  }
});

it("saves a long edited answer via the /talk relay and keeps it inside a 320px phone", async () => {
  const page = await browser.newPage({ viewport: { width: 320, height: 700 }, reducedMotion: "reduce" });
  try {
    const response = await page.goto(`${origin}/talk/${publicRelay.slug}`);
    expect(response?.status()).toBe(200);
    await page.getByRole("textbox", { name: "Your email" }).fill("sam@example.com");
    await page.getByRole("button", { name: "Send code" }).click();
    const code = page.getByRole("textbox", { name: "6-digit code" });
    await code.waitFor();
    expect(publicRelay.code).toMatch(/^\d{6}$/);
    await code.fill(publicRelay.code);
    await page.getByRole("button", { name: "Continue" }).click();
    await page.getByRole("button", { name: "Answer in writing" }).click();
    const original = `We match them by hand against ${"INV2026".repeat(8)}0042 every Friday.`;
    const edited = `We match them against ${"INV2026".repeat(12)}0095 every Monday.`;
    await page.getByRole("textbox", { name: "Your answer" }).fill(original);
    await page.getByRole("button", { name: "Send answer" }).click();
    const line = page.locator(".mdisc-review-lines li").filter({ has: page.getByText("You", { exact: true }) });
    await line.getByText(original, { exact: true }).waitFor();
    // Text that overflows paints outside its box without moving it, so compare scroll widths too.
    const fits = () => line.evaluate((node) => node.scrollWidth <= node.clientWidth
      && [...node.querySelectorAll<HTMLElement>("p, form")].every((child) => child.scrollWidth <= child.clientWidth + 1)
      // An input scrolls its own long value; only its box must stay inside the line.
      && [...node.querySelectorAll<HTMLElement>("p, form, input, button")].every((child) => child.getBoundingClientRect().right <= node.getBoundingClientRect().right + 0.5));
    expect(await fits()).toBe(true);
    await page.getByRole("button", { name: "Edit this line" }).click();
    expect(await fits()).toBe(true);
    const editor = page.getByRole("textbox", { name: "Edit your answer" });
    expect((await editor.boundingBox())!.width).toBeGreaterThanOrEqual(160);
    await editor.fill(edited);
    const saved = page.waitForResponse((response) =>
      response.url().endsWith(`/api/discovery/public/${publicRelay.slug}/rpc`)
        && response.request().postDataJSON()?.action === "edit");
    await page.getByRole("button", { name: "Save" }).click();
    expect((await saved).ok()).toBe(true);
    await line.getByText(edited, { exact: true }).waitFor();
    await line.getByText("Edited", { exact: true }).waitFor();
    expect(await fits()).toBe(true);
    expect(await page.locator(".mdisc-scroll").evaluate((node) => node.scrollWidth <= node.clientWidth)).toBe(true);
    await page.reload();
    await line.getByText(edited, { exact: true }).waitFor();
    await line.getByText("Edited", { exact: true }).waitFor();
    expect(await fits()).toBe(true);
  } finally {
    await page.close();
  }
});

it.each([spacedTitle, unbrokenTitle])("keeps the Studio picker title on one line and preserves its chevron (%s)", async (title) => {
  const page = await open("studio=1&w=600&h=700");
  try {
    await page.setViewportSize({ width: 600, height: 900 });
    const picker = page.getByRole("combobox", { name: "Program" });
    await expect.poll(() => picker.isVisible()).toBe(true);
    await picker.click();
    const option = page.getByRole("option", { name: title, exact: true });
    const menuBox = (await page.getByRole("listbox").boundingBox())!;
    expect(menuBox.x + menuBox.width).toBeLessThanOrEqual(600);
    const optionText = option.getByText(title, { exact: true });
    expect(await optionText.evaluate((node) => node.scrollWidth <= node.clientWidth + 1)).toBe(true);
    await option.click();
    await expect.poll(() => picker.textContent()).toBe(title);
    const box = (await picker.boundingBox())!;
    expect(box.width).toBeLessThanOrEqual(240.5);
    // The value is truncated inside the trigger, not painted past its edge.
    expect(await picker.evaluate((node) => node.scrollWidth <= node.clientWidth + 1)).toBe(true);
    const value = picker.locator("[data-slot='select-value']");
    expect(await value.evaluate((node) => getComputedStyle(node).whiteSpace)).toBe("nowrap");
    expect(await value.evaluate((node) => getComputedStyle(node).textOverflow)).toBe("ellipsis");
    expect(await picker.locator("svg").evaluate((icon) => {
      const bounds = icon.getBoundingClientRect();
      return bounds.width >= 12 && bounds.right <= icon.closest("[role='combobox']")!.getBoundingClientRect().right;
    })).toBe(true);
  } finally {
    await page.close();
  }
});
