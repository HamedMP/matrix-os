import { readFile } from "node:fs/promises";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { chromium, type Browser } from "playwright";
import { afterAll, beforeAll, expect, it } from "vitest";
import { SettingsFrame, SettingsPageArea } from "../../../packages/ui/src/settings/SettingsFrame";
import { registerSettingsPage } from "../../../packages/ui/src/settings/registry";

let browser: Browser;
let css: string;
let unregister: () => void;
beforeAll(async () => {
  unregister = registerSettingsPage({
    id: "appearance", label: "Appearance", group: "interface",
    icon: () => null, load: async () => () => null,
  });
  css = await readFile(new URL("../../../packages/ui/src/settings/settings.css", import.meta.url), "utf8");
  browser = await chromium.launch({ executablePath: process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE });
});
afterAll(async () => {
  unregister?.();
  await browser?.close();
});

it.each([true, false])("fills the Studio tab and centers 720px of content with inline navigation %s", async inlineNav => {
  const props = { activeId: "appearance", context: {} };
  const frame = inlineNav
    ? createElement(SettingsFrame, { ...props, onNavigate: () => undefined })
    : createElement(SettingsPageArea, props);
  const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
  try {
    await page.setContent(`<style>*{box-sizing:border-box}body{margin:0}main{display:flex;width:1132px;height:800px}${css}</style><main>${renderToStaticMarkup(frame)}</main>`);
    const column = page.locator(".mx-settings-column");
    const sizes = await column.evaluate(element => {
      const bounds = element.getBoundingClientRect();
      const style = getComputedStyle(element);
      const area = element.closest(".mx-settings-main")!.getBoundingClientRect();
      return {
        tabRight: area.right,
        contentWidth: bounds.width - parseFloat(style.paddingLeft) - parseFloat(style.paddingRight),
        centerOffset: (bounds.left + bounds.right - area.left - area.right) / 2,
      };
    });
    expect(sizes.tabRight).toBe(1132);
    expect(sizes.contentWidth).toBe(720);
    expect(Math.abs(sizes.centerOffset)).toBeLessThan(1);
    await page.setViewportSize({ width: 360, height: 700 });
    await page.locator("main").evaluate(element => { element.style.width = "100%"; });
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(360);
  } finally { await page.close(); }
});
