// Run against a compiled, managed Studio shell in personal context with BASE_URL set.
import { test } from "node:test";
import { chromium, expect } from "@playwright/test";

test("Choose organization opens Organization Settings from personal Team", async () => {
  if (!process.env.BASE_URL) throw new Error("Set BASE_URL to the compiled Studio shell under test.");
  const browser = await chromium.launch({ executablePath: process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE });
  try {
    const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
    await page.goto(process.env.BASE_URL, { waitUntil: "domcontentloaded" });
    await page.getByTitle("Desktop and Canvas views").filter({ visible: true }).first().click();
    await page.getByRole("menuitem", { name: /^Studio view/ }).click();
    const studio = page.getByTestId("web-studio");
    await studio.getByRole("button", { name: "Team", exact: true }).first().click();

    await expect(studio.getByRole("heading", { name: "No organization", exact: true })).toBeVisible();
    const frame = page.locator(".mx-settings-frame");
    await expect(frame).toBeHidden();
    const errors = [];
    page.on("pageerror", error => errors.push(error.message));
    await studio.getByRole("button", { name: "Choose organization", exact: true }).click();
    await expect(frame.getByRole("navigation", { name: "Settings" }).getByRole("button", { name: "Organization", exact: true }))
      .toHaveAttribute("aria-current", "page", { timeout: 15_000 });
    await expect(frame.locator(".mx-settings-breadcrumb__current")).toHaveText("Organization");
    await expect(frame.locator(".mx-settings-column").getByRole("heading", { name: "Organization", exact: true })).toBeVisible({ timeout: 15_000 });
    await expect(frame.getByRole("alert")).toBeHidden();
    expect(errors).not.toContain("host is not defined");
  } finally {
    await browser.close();
  }
});
