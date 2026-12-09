import { readFile } from "node:fs/promises";
import { createRequire } from "node:module";
import { resolve } from "node:path";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { expect, it } from "vitest";
import { Button } from "../../../packages/ui/src/Button.js";

const root = resolve(import.meta.dirname, "../../..");
const { chromium } = createRequire(resolve(root, "packages/mcp-browser/package.json"))("playwright") as typeof import("playwright");

function luminance([r, g, b]: number[]): number {
  const c = [r!, g!, b!].map(v => { const x = v / 255; return x <= 0.03928 ? x / 12.92 : ((x + 0.055) / 1.055) ** 2.4; });
  return 0.2126 * c[0]! + 0.7152 * c[1]! + 0.0722 * c[2]!;
}
const ratio = (a: number[], b: number[]) => { const [hi, lo] = [luminance(a), luminance(b)].sort((x, y) => y - x); return (hi! + 0.05) / (lo! + 0.05); };

it("the My apps Undo button stays readable on its inverse toast in Studio light and dark (Codex r6 P1-5)", async () => {
  // The shared Button styles itself inline from --matrix-* tokens, so only the token sheets are needed.
  const [studioTokens, storeStyles] = await Promise.all([
    readFile(resolve(root, "packages/brand/src/studio/tokens.css"), "utf8"),
    readFile(resolve(root, "packages/ui/src/store/store.css"), "utf8"),
  ]);
  const markup = renderToStaticMarkup(createElement("section", { className: "matrix-store" },
    createElement("div", { className: "mxst-toast", role: "status" }, "Folio moved to Trash.", createElement(Button, { variant: "secondary", size: "sm" }, "Undo"))));
  const browser = await chromium.launch();
  try {
    const page = await browser.newPage();
    await page.setContent(`<style>${studioTokens} ${storeStyles}</style>${markup}`);
    for (const theme of ["light", "dark"]) {
      await page.evaluate(t => { document.documentElement.setAttribute("data-studio-v2", ""); document.documentElement.setAttribute("data-studio-theme", t); }, theme);
      const colors = await page.evaluate(() => {
        const rgb = (s: string) => (s.match(/[\d.]+/g) ?? []).slice(0, 3).map(Number);
        const toast = getComputedStyle(document.querySelector(".mxst-toast")!);
        const button = getComputedStyle(document.querySelector(".mxst-toast button")!);
        return { toastBg: rgb(toast.backgroundColor), label: rgb(button.color) };
      });
      expect(ratio(colors.label, colors.toastBg), `${theme}: Undo label on toast`).toBeGreaterThanOrEqual(4.5);
    }
  } finally {
    await browser.close();
  }
});
