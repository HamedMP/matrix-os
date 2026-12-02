import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { afterAll, afterEach, beforeAll, expect, it } from "vitest";
import { _electron, type ElectronApplication, type Page } from "playwright";
import { startChatTitleGateway } from "./fixtures/chat-title-gateway";
import { closeElectronApp } from "./fixtures/close-electron";
import { dismissGettingStartedOnInteraction } from "./fixtures/getting-started";

const root = resolve(__dirname, "../../..");
const requireDesktop = createRequire(join(root, "desktop/package.json"));
const evidence = process.env.MATRIX_ARCHIVE_EVIDENCE_DIR ?? join(tmpdir(), "matrix-archive-feedback-evidence");
let app: ElectronApplication;
let page: Page;
let gateway: Awaited<ReturnType<typeof startChatTitleGateway>>;
let profile: string;

beforeAll(async () => {
  if (!existsSync(join(root, "desktop/out/main/index.js"))) throw new Error("Build Desktop before running the archive journey");
  gateway = await startChatTitleGateway({ initialTitle: "Archive feedback", archiveFeedback: true });
  console.info("Archive journey: fixture gateway ready");
  profile = mkdtempSync(join(tmpdir(), "matrix-archive-profile-"));
  mkdirSync(evidence, { recursive: true });
  const options = { executablePath: requireDesktop("electron") as string, timeout: 20_000,
    args: [join(root, "tests/e2e/desktop/fixtures/canonical-input-electron.mjs")],
    env: { ...process.env, OPERATOR_GATEWAY_URL: gateway.url, OPERATOR_USER_DATA_DIR: profile, MATRIX_DESKTOP_QA_IDENTITY: "isolated" } };
  app = await _electron.launch(options);
  console.info("Archive journey: credential-seeding app launched");
  const encrypted = await app.evaluate(async ({ app, safeStorage }) => {
    await app.whenReady();
    return Array.from(safeStorage.encryptString(JSON.stringify({ accessToken: "stub-token-1", expiresAt: Date.now() + 3_600_000, userId: "user-1", handle: "neo" })));
  });
  writeFileSync(join(profile, "credential.bin"), Buffer.from(encrypted));
  console.info("Archive journey: synthetic credential saved");
  await closeElectronApp(app);
  app = await _electron.launch({ ...options, recordVideo: { dir: evidence, size: { width: 1280, height: 850 } } });
  page = await app.firstWindow();
  page.on("pageerror", error => console.warn("Archive journey renderer error:", error.message));
  console.info("Archive journey: signed-in window ready");
  page.setDefaultTimeout(15_000);
  await dismissGettingStartedOnInteraction(page);
  await page.getByRole("button", { name: "Chat", exact: true }).dblclick();
  const done = page.getByRole("button", { name: "Done", exact: true });
  if (await done.getAttribute("aria-expanded") === "false") await done.click();
  await page.getByRole("button", { name: "Archive feedback", exact: true }).click();
  await page.getByRole("button", { name: "Rename Archive feedback", exact: true }).waitFor();
}, 60_000);

afterEach(async context => {
  if (context.task.result?.state !== "fail" || !page || page.isClosed()) return;
  await page.screenshot({ path: join(evidence, "electron-archive-failure.png") });
  writeFileSync(join(evidence, "electron-archive-failure.html"), await page.content());
  writeFileSync(join(evidence, "electron-archive-failure.json"), JSON.stringify({ lifecycle: gateway.getLifecycle() }));
});

afterAll(async () => {
  try {
    if (page && !page.isClosed()) {
      await page.screenshot({ path: join(evidence, "electron-archive-final.png"), timeout: 2_000 });
      writeFileSync(join(evidence, "electron-archive-final.html"), await page.content());
      writeFileSync(join(evidence, "electron-archive-final.json"), JSON.stringify({ lifecycle: gateway.getLifecycle() }));
    }
  } finally {
    try { if (app) await closeElectronApp(app); }
    finally {
      try { await gateway?.close(); }
      finally { if (profile) rmSync(profile, { recursive: true, force: true }); }
    }
  }
});

it("keeps feedback inside a floating Chat window and confirms native Undo before restoring", async () => {
  await page.getByRole("button", { name: "Search chats", exact: true }).focus();
  await page.keyboard.press(process.platform === "darwin" ? "Meta+Shift+a" : "Control+Shift+a");
  await expect.poll(() => gateway.getLifecycle(), { message: "Archive shortcut must reach the gateway before checking toast feedback" }).toBe("archived");
  await page.getByRole("button", { name: "View archived", exact: true }).waitFor();
  const toast = page.getByRole("status").filter({ hasText: "Archived Archive feedback" });
  const host = page.locator("[data-chat-notification-host]").filter({ has: toast });
  const windowBox = await host.boundingBox();
  const toastBox = await toast.boundingBox();
  expect(windowBox).not.toBeNull(); expect(toastBox).not.toBeNull();
  expect(Math.abs(windowBox!.x + windowBox!.width - toastBox!.x - toastBox!.width - 16)).toBeLessThan(3);
  expect(Math.abs(windowBox!.y + windowBox!.height - toastBox!.y - toastBox!.height - 16)).toBeLessThan(3);
  await page.screenshot({ path: join(evidence, "electron-archive-toast.png") });
  await page.getByRole("button", { name: "Archived", exact: true }).click();
  await page.getByRole("checkbox", { name: "Select Archive feedback", exact: true }).check();
  const shortcut = process.platform === "darwin" ? "Meta+z" : "Control+z";
  await page.keyboard.press(shortcut);
  const dialog = page.getByRole("dialog", { name: "Undo archive?", exact: true });
  await dialog.waitFor();
  expect(gateway.getLifecycle()).toBe("archived");
  const dialogBox = await dialog.boundingBox();
  expect(dialogBox).not.toBeNull();
  for (const dimension of ["x", "y", "width", "height"] as const) {
    expect(Math.abs(dialogBox![dimension] - windowBox![dimension])).toBeLessThan(2);
  }
  expect(await dialog.evaluate(element => {
    const backdrop = getComputedStyle(element, "::backdrop");
    return { color: backdrop.backgroundColor, blur: backdrop.backdropFilter };
  })).toEqual({ color: "rgba(0, 0, 0, 0)", blur: "none" });
  await page.screenshot({ path: join(evidence, "electron-archive-confirmation.png") });
  await dialog.getByRole("button", { name: "Cancel", exact: true }).click();
  expect(gateway.getLifecycle()).toBe("archived");
  await page.keyboard.press(shortcut);
  await dialog.getByRole("button", { name: "Undo archive", exact: true }).click();
  await expect.poll(() => gateway.getLifecycle()).toBe("active");
  await page.getByRole("toolbar", { name: "Archive selection", exact: true }).waitFor({ state: "hidden" });
  await page.getByRole("checkbox", { name: "Select Archive feedback", exact: true }).waitFor({ state: "hidden" });
  await page.getByRole("button", { name: "Archive feedback", exact: true }).waitFor();
});
