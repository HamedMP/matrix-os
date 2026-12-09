import { mkdir } from "node:fs/promises";
import { join, resolve } from "node:path";
import { build } from "esbuild";
import { chromium } from "playwright";
import { expect, it } from "vitest";

const root = resolve(__dirname, "../../..");
/** Set to write light.png and dark.png for visual QA (kept outside the repo). */
const captureDir = process.env.RESEARCH_CAPTURE_DIR;

it("renders the 38.7 Research answer from Studio tokens in Light and Dark", async () => {
  const bundle = await build({
    absWorkingDir: root,
    stdin: {
      resolveDir: root,
      loader: "tsx",
      contents: `
        import { createRoot } from "react-dom/client";
        import "./packages/ui/src/studio/studio.css";
        import { ResearchView } from "./packages/ui/src/office-research/ResearchView";
        import { createFixtureResearchClient, RESEARCH_FIXTURE_QUESTION } from "./packages/ui/src/office-research/research-model";
        const client = createFixtureResearchClient({ available: true, delayMs: 0 });
        createRoot(document.querySelector("#root")).render(<ResearchView client={client} initialQuery={RESEARCH_FIXTURE_QUESTION} />);`,
    },
    jsx: "automatic",
    bundle: true,
    write: false,
    outdir: "research-capture",
  });
  const js = bundle.outputFiles.find((file) => file.path.endsWith(".js"))!.text;
  const css = bundle.outputFiles.find((file) => file.path.endsWith(".css"))!.text;
  const browser = await chromium.launch({
    ...(process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE ? { executablePath: process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE } : {}),
  });
  try {
    // The Figma tab body: 1132 × 832 under the tab strip.
    const page = await browser.newPage({ viewport: { width: 1132, height: 832 }, deviceScaleFactor: 1 });
    await page.setContent('<!doctype html><html data-studio-v2 data-studio-theme="light"><head></head><body style="margin:0;height:100vh;display:flex"><div id="root" style="display:flex;flex:1"></div></body></html>');
    await page.addStyleTag({ content: css });
    await page.addScriptTag({ content: js });
    await page.getByText("Opus 5 · 14s").waitFor({ state: "visible" });

    const surface = page.locator(".mxr-root");
    const sources = page.locator(".mxr-sources");
    const looks: Record<string, string[]> = {};
    for (const mode of ["light", "dark"] as const) {
      await page.evaluate((value) => { document.documentElement.dataset.studioTheme = value; }, mode);
      // Let the row border/background transitions (--studio-motion-status) settle before reading or capturing.
      await page.waitForTimeout(400);
      looks[mode] = [
        await surface.evaluate((node) => getComputedStyle(node).backgroundColor),
        await sources.evaluate((node) => getComputedStyle(node).backgroundColor),
        await page.locator(".mxr-question").evaluate((node) => getComputedStyle(node).backgroundColor),
      ];
      expect(await page.locator(".mxr-source").count()).toBe(4);
      if (captureDir) {
        await mkdir(captureDir, { recursive: true });
        await page.screenshot({ path: join(captureDir, `${mode}.png`) });
      }
    }
    // Every surface changes with the theme: nothing is a fixed color.
    looks.light!.forEach((value, index) => expect(value).not.toBe(looks.dark![index]));
  } finally {
    await browser.close();
  }
});
