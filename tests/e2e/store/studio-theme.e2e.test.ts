import { readFile } from "node:fs/promises";
import { createRequire } from "node:module";
import { resolve } from "node:path";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { expect, it } from "vitest";
import { Button } from "../../../packages/ui/src/Button.js";
import { Dialog } from "../../../packages/ui/src/Dialog.js";

const root = resolve(import.meta.dirname, "../../..");
const { chromium } = createRequire(resolve(root, "packages/mcp-browser/package.json"))("playwright") as typeof import("playwright");

it("updates the Store surface, action and open dialog when Studio Appearance changes", async () => {
  const [studioTokens, storeStyles] = await Promise.all([
    readFile(resolve(root, "packages/brand/src/studio/tokens.css"), "utf8"),
    readFile(resolve(root, "packages/ui/src/store/store.css"), "utf8"),
  ]);
  const markup = renderToStaticMarkup(createElement("section", { className: "matrix-store" },
    createElement(Button, { size: "sm" }, "Get"),
    createElement(Dialog, { open: true, onClose: () => undefined, className: "mxst-dialog", "aria-label": "Install app" }, "Install app"),
  ));
  const browser = await chromium.launch();
  try {
    const page = await browser.newPage({ colorScheme: "dark" });
    // Simulate legacy tokens staying light while the Studio host switches Appearance.
    await page.setContent(`<style>:root {
      --bg-surface: #fff;
      --text-primary: #111;
      --matrix-primary: #171717;
      --matrix-primary-fg: #fafafa;
      --matrix-card-fg: #111;
    } ${studioTokens} ${storeStyles}</style>${markup}`);
    await page.evaluate(() => {
      const root = document.documentElement;
      root.setAttribute("data-studio-v2", "");
      root.setAttribute("data-studio-theme", "light");
      document.querySelector("dialog")?.show();
    });
    const colors = () => page.evaluate(() => {
      const style = (selector: string) => getComputedStyle(document.querySelector(selector)!);
      return {
        background: style(".matrix-store").backgroundColor,
        text: style(".matrix-store").color,
        action: style(".matrix-store button").backgroundColor,
        dialog: style(".mxst-dialog").backgroundColor,
        dialogText: style(".mxst-dialog").color,
      };
    });
    const light = await colors();
    await page.evaluate(() => document.documentElement.setAttribute("data-studio-theme", "dark"));
    await expect.poll(colors).toEqual({
      background: "rgb(12, 12, 12)", text: "rgb(240, 240, 240)", action: "rgb(229, 229, 229)",
      dialog: "rgb(26, 26, 26)", dialogText: "rgb(240, 240, 240)",
    });
    expect(light).toEqual({
      background: "rgb(255, 255, 255)", text: "rgb(10, 10, 10)", action: "rgb(23, 23, 23)",
      dialog: "rgb(255, 255, 255)", dialogText: "rgb(10, 10, 10)",
    });
  } finally {
    await browser.close();
  }
});
