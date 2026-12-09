import { readFile } from "node:fs/promises";
import { createRequire } from "node:module";
import { resolve } from "node:path";
import { expect, it } from "vitest";

const root = resolve(import.meta.dirname, "../../..");
const { chromium } = createRequire(resolve(root, "packages/mcp-browser/package.json"))("playwright") as typeof import("playwright");

it("the Store search field focuses with one soft ring, not the shell's amber ring on top of a 2 px outline", async () => {
  const [studioTokens, storeStyles] = await Promise.all([
    readFile(resolve(root, "packages/brand/src/studio/tokens.css"), "utf8"),
    readFile(resolve(root, "packages/ui/src/store/store.css"), "utf8"),
  ]);
  const browser = await chromium.launch();
  try {
    const page = await browser.newPage();
    // The shell's global focus rule (seen in Electron Studio): an amber box-shadow on every focus-visible element.
    await page.setContent(`<style>
      :root { --focus-ring: 0 0 0 3px rgba(224, 170, 82, 0.33); }
      :focus-visible:where(:not(.mxo-root *)) { box-shadow: var(--focus-ring); border-radius: 4px; outline: none; }
      ${studioTokens} ${storeStyles}
    </style>
    <section class="matrix-store"><form class="mxst-searchbox" role="search"><input type="search" aria-label="Search the Matrix Store" /><kbd>/</kbd></form><button type="button">Get</button></section>`);
    await page.evaluate(() => document.documentElement.setAttribute("data-studio-v2", ""));
    await page.locator("input").focus();
    const styles = await page.evaluate(() => {
      const input = getComputedStyle(document.querySelector("input")!);
      const box = getComputedStyle(document.querySelector(".mxst-searchbox")!);
      return { inputShadow: input.boxShadow, boxOutline: box.outlineStyle, boxShadow: box.boxShadow };
    });
    expect(styles.inputShadow).toBe("none");
    expect(styles.boxOutline).toBe("none");
    expect(styles.boxShadow).not.toBe("none");
    expect(styles.boxShadow).not.toContain("224, 170, 82");
    // Store buttons keep their own focus outline only.
    await page.keyboard.press("Tab");
    const button = await page.evaluate(() => { const s = getComputedStyle(document.querySelector("button")!); return { outline: s.outlineStyle, shadow: s.boxShadow, focused: document.activeElement?.tagName }; });
    expect(button).toEqual({ outline: "solid", shadow: "none", focused: "BUTTON" });
  } finally {
    await browser.close();
  }
});
