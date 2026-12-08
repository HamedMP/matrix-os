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

const root = resolve(__dirname, "../../..");
const { chromium } = createRequire(resolve(root, "shell/package.json"))("@playwright/test") as typeof import("@playwright/test");

let handle: Awaited<ReturnType<typeof createTestDb>>;
let runtime: DiscoveryRuntime;
let server: ServerType;
let origin: string;
let browser: Browser;
let programmeId: string;

beforeAll(async () => {
  handle = await createTestDb();
  runtime = await startDiscovery({
    kysely: handle.db, ownerId: "owner_1", hostLabel: "Main computer", gate: staticGate("all"), resolveActor: headerActor, workerIntervalMs: 0,
    hostKey: hostKeyFromBytes(randomBytes(32)), mailer: { sendInvite: async () => undefined },
  });
  // The newest programme opens by default: create the long-titled one first.
  await runtime.programmes!.create("owner_1", { title: "A very long programme title for the quarterly accounts payable automation review", teams: ["Finance"], weeks: 4 });
  programmeId = (await runtime.programmes!.create("owner_1", { title: "Finance ops discovery", teams: ["Finance"], weeks: 6 })).programme.id;
  const draft = { ...defaultInterviewDraft(["Finance"]), title: "How we pay suppliers", goals: ["Find manual steps"], topics: [{ id: "t1", title: "Invoices", required: true, questions: ["How do invoices reach you?"] }] };
  const interview = await runtime.interviews!.publish(programmeId, (await runtime.interviews!.create(programmeId, "owner_1", draft)).id, 1);

  const bundle = await build({
    entryPoints: [resolve(__dirname, "fixtures/discover-page.tsx")],
    bundle: true, write: false, outdir: resolve(__dirname, "fixtures/.out"), entryNames: "app", format: "esm", platform: "browser", jsx: "automatic", logLevel: "error",
    loader: { ".svg": "dataurl", ".png": "dataurl", ".woff2": "dataurl" },
    define: { "process.env.NODE_ENV": "\"production\"" },
    alias: {
      "@matrix-os/brand/studio": resolve(root, "packages/brand/src/studio/index.ts"),
      "@matrix-os/brand": resolve(root, "packages/brand/src/index.ts"),
    },
  });
  const css = (await Promise.all([
    "packages/brand/src/studio/tokens.css", "packages/ui/src/studio/studio.css", "packages/ui/src/discovery/discovery.css",
  ].map((file) => readFile(resolve(root, file), "utf8")))).join("\n");
  const app = new Hono();
  app.route("/api/discovery", runtime.routes);
  const output = (ext: string) => bundle.outputFiles.find((file) => file.path.endsWith(`app.${ext}`))?.text ?? "";
  app.get("/app.js", (c) => c.body(output("js"), 200, { "content-type": "text/javascript" }));
  app.get("/", (c) => c.html(`<!doctype html><html${c.req.query("studio") === "1" ? " data-studio-v2 data-studio-theme=\"light\"" : ""}><head><meta charset="utf-8"><style>*{box-sizing:border-box}body{margin:0}${css}\n${output("css")}</style></head><body><div id="root"></div><script type="module" src="/app.js"></script></body></html>`));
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
  await runtime?.close();
  await handle?.destroy();
});

async function open(query: string): Promise<Page> {
  const page = await browser.newPage({ viewport: { width: 1440, height: 900 }, reducedMotion: "reduce" });
  await page.goto(`${origin}/?${query}`);
  return page;
}

async function hostBox(page: Page) {
  return (await page.locator(".discover-host").boundingBox())!;
}

/** Wheel-scroll the pane until `target` is inside the host, or give up after `steps`. */
async function wheelTo(page: Page, target: ReturnType<Page["getByRole"]>, steps = 20) {
  const host = await hostBox(page);
  await page.mouse.move(host.x + host.width / 2, host.y + host.height / 2);
  for (let i = 0; i < steps; i += 1) {
    const box = await target.boundingBox();
    if (box && box.y >= host.y && box.y + box.height <= host.y + host.height) return box;
    await page.mouse.wheel(0, 200);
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

it("keeps a saved report and its actions inside a 320px Web window", async () => {
  const page = await open("w=320&h=700");
  try {
    // The smallest Web Desktop window (useWindowManager min width 320) keeps every header action.
    const header = page.locator(".mdisc-header");
    await expect.poll(() => header.isVisible()).toBe(true);
    const host = await hostBox(page);
    for (const name of ["Share report", "New interview", "New programme"]) {
      const box = (await header.getByRole("button", { name }).boundingBox())!;
      expect(box.x).toBeGreaterThanOrEqual(host.x);
      expect(box.x + box.width).toBeLessThanOrEqual(host.x + host.width);
    }
    await page.getByRole("button", { name: "Share report" }).click();
    await page.getByRole("button", { name: "Create report v1" }).click();
    const pdf = page.getByRole("link", { name: /Download PDF/ }).or(page.getByRole("button", { name: /Download PDF/ }));
    await expect.poll(() => pdf.first().isVisible()).toBe(true);
    expect(await page.locator(".mdisc-scroll").evaluate((node) => node.scrollLeft)).toBe(0);
    expect(await page.locator(".mdisc-scroll").evaluate((node) => node.scrollWidth <= node.clientWidth)).toBe(true);
    for (const action of [pdf.first(), page.getByRole("button", { name: /Copy link/ })]) {
      const box = (await action.boundingBox())!;
      expect(box.x + box.width).toBeLessThanOrEqual(host.x + host.width);
    }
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

it("keeps a long answer and its line editor inside a 320px phone on /talk review", async () => {
  const page = await open("surface=transcript&w=320&h=700");
  try {
    const line = page.locator(".mdisc-review-lines li").nth(1);
    await expect.poll(() => line.isVisible()).toBe(true);
    // Text that overflows paints outside its box without moving it, so compare scroll widths too.
    const fits = () => line.evaluate((node) => node.scrollWidth <= node.clientWidth
      && [...node.querySelectorAll<HTMLElement>("p, form")].every((child) => child.scrollWidth <= child.clientWidth + 1)
      // An input scrolls its own long value; only its box must stay inside the line.
      && [...node.querySelectorAll<HTMLElement>("p, form, input, button")].every((child) => child.getBoundingClientRect().right <= node.getBoundingClientRect().right + 0.5));
    expect(await fits()).toBe(true);
    await page.getByRole("button", { name: "Edit this line" }).click();
    expect(await fits()).toBe(true);
    expect((await page.getByRole("textbox", { name: "Edit your answer" }).boundingBox())!.width).toBeGreaterThanOrEqual(160);
    await page.getByRole("button", { name: "Save" }).click();
    await expect.poll(() => page.getByRole("textbox", { name: "Edit your answer" }).count()).toBe(0);
    expect(await fits()).toBe(true);
    expect(await page.locator(".mdisc-scroll").evaluate((node) => node.scrollWidth <= node.clientWidth)).toBe(true);
  } finally {
    await page.close();
  }
});

it("keeps a long programme title inside the Studio header picker", async () => {
  const page = await open("studio=1&w=900&h=700");
  try {
    const picker = page.getByRole("combobox", { name: "Programme" });
    await expect.poll(() => picker.isVisible()).toBe(true);
    await picker.click();
    await page.getByRole("option", { name: /A very long programme title/ }).click();
    await expect.poll(() => picker.textContent()).toMatch(/A very long programme title/);
    const box = (await picker.boundingBox())!;
    expect(box.width).toBeLessThanOrEqual(240.5);
    // The value is truncated inside the trigger, not painted past its edge.
    expect(await picker.evaluate((node) => node.scrollWidth <= node.clientWidth + 1)).toBe(true);
    expect(await picker.evaluate((node) => [...node.querySelectorAll<HTMLElement>("span")].every((child) => child.getBoundingClientRect().right <= node.getBoundingClientRect().right + 0.5))).toBe(true);
  } finally {
    await page.close();
  }
});
