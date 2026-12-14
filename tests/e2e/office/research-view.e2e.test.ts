import { mkdir, readFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import { compile } from "@tailwindcss/node";
import { Scanner } from "@tailwindcss/oxide";
import { buildBrowserFixture } from "../fixtures/build-browser-fixture";
import { chromium } from "playwright";
import { expect, it } from "vitest";

const root = resolve(__dirname, "../../..");
/** Set to write light.png and dark.png for visual QA (kept outside the repo). */
const captureDir = process.env.RESEARCH_CAPTURE_DIR;

/** The Tailwind utilities the shared ChatPromptInput uses; both hosts compile them from packages/ui/src/chat. */
async function composerUtilities(): Promise<string> {
  const compiler = await compile('@import "tailwindcss";', { base: root, onDependency: () => undefined });
  const source = await readFile(resolve(root, "packages/ui/src/chat/composer/ChatPromptInput.tsx"), "utf8");
  return compiler.build(new Scanner({}).scanFiles([{ content: source, extension: "tsx" }]));
}

it("renders the 38.7 Research answer from Studio tokens in Light and Dark", async () => {
  const bundle = await buildBrowserFixture({
    absWorkingDir: root,
    stdin: {
      resolveDir: root,
      loader: "tsx",
      contents: `
        import { createRoot } from "react-dom/client";
        import "./packages/ui/src/studio/studio.css";
        import "./packages/ui/src/chat/composer/chat-composer.css";
        import { ResearchView } from "./packages/ui/src/office-research/ResearchView";
        import { createFixtureResearchClient, RESEARCH_FIGMA_PRESENTATION, RESEARCH_FIXTURE_QUESTION } from "./packages/ui/src/office-research/research-model";
        const client = createFixtureResearchClient({ delayMs: 0 });
        createRoot(document.querySelector("#root")).render(
          <ResearchView client={client} presentation={RESEARCH_FIGMA_PRESENTATION} initialQuery={RESEARCH_FIXTURE_QUESTION} />);`,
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
    await page.addStyleTag({ content: await composerUtilities() });
    await page.addStyleTag({ content: css });
    // about:blank has no Clipboard API, and the copy button hides without one; give it the hosts' API shape.
    await page.evaluate(() => {
      if (!navigator.clipboard) Object.defineProperty(navigator, "clipboard", { value: { writeText: async () => undefined }, configurable: true });
    });
    await page.addScriptTag({ content: js });
    await page.getByText("Opus 5 · 14s").waitFor({ state: "visible" });
    expect(await page.getByRole("button", { name: "Copy answer" }).isVisible()).toBe(true);
    expect(await page.locator(".mxr-root").evaluate((node) => node.classList.contains("ph-no-capture"))).toBe(true);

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
    // In Dark the brand marks sit on a light tile, so Jira and Notion keep their contrast.
    expect(await page.locator('[data-mark="jira"]').evaluate((node) => getComputedStyle(node).backgroundColor)).not.toBe("rgba(0, 0, 0, 0)");

    // A narrow Studio split stacks Searched under the answer.
    await page.setViewportSize({ width: 560, height: 832 });
    expect(await page.locator(".mxr-body").evaluate((node) => getComputedStyle(node).flexDirection)).toBe("column");
    expect(await sources.evaluate((node) => node.getBoundingClientRect().width)).toBe(560);
    if (captureDir) await page.screenshot({ path: join(captureDir, "dark-narrow.png") });
    // N-3: the composer stays on screen in a short narrow split; the thread and Searched scroll instead.
    await page.setViewportSize({ width: 560, height: 520 });
    const composer = await page.locator(".mxr-composer").boundingBox();
    expect(composer).not.toBeNull();
    expect(composer!.y + composer!.height).toBeLessThanOrEqual(520);
  } finally {
    await browser.close();
  }
});
