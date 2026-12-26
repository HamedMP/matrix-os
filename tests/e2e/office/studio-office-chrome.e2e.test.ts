import { readFile } from "node:fs/promises";
import { resolve } from "node:path";
import { build } from "esbuild";
import { chromium } from "playwright";
import { expect, it } from "vitest";

const root = resolve(__dirname, "../../..");
const shared = resolve(root, "home/apps/_shared");

it("keeps Office actions and Home navigation visible in a narrow Studio tab as Appearance changes", async () => {
  const bundle = await build({
    absWorkingDir: root,
    stdin: {
      resolveDir: root,
      loader: "tsx",
      contents: `
        import { useState } from "react";
        import { createRoot } from "react-dom/client";
        import { Dialog } from "./home/apps/_shared/office-ui/Dialog";
        import { OfficeHome } from "./home/apps/_shared/office-ui/home/OfficeHome";
        import { useOfficeHome } from "./home/apps/_shared/office-ui/home/office-home-client";
        const officeHome = { list: async () => ({ items: [], nextCursor: null,
          counts: { pinned: 0, shared: null, org: null, trash: null }, asOf: "2026-12-08T10:00:00.000Z" }) };
        const noop = () => undefined;
        function App() {
          const home = useOfficeHome(officeHome, "docs");
          const [picker, setPicker] = useState(false);
          return <><OfficeHome home={home} appName="Docs" kind="document" noun="documents" newLabel="New document"
            titleIcon={<span>○</span>} templates={[]}
            empty={{ icon: null, headline: "No documents yet", description: "", primary: { label: "Start blank", onClick: noop } }}
            onOpen={noop} onNew={noop} onOpenPicker={() => setPicker(true)} onTemplate={noop} />
            <Dialog open={picker} title="Open a document" onClose={() => setPicker(false)}
              footer={<button className="oui-button oui-button--primary">Choose file</button>} />
          </>;
        }
        createRoot(document.querySelector("#root")).render(<App />);`,
    },
    loader: { ".css": "empty" },
    jsx: "automatic",
    bundle: true,
    write: false,
  });
  const browser = await chromium.launch({
    ...(process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE ? { executablePath: process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE } : {}),
  });
  try {
    const page = await browser.newPage({ viewport: { width: 650, height: 760 } });
    await page.setContent('<!doctype html><html><head></head><body><div id="root"></div></body></html>');
    for (const file of ["matrix-brand.css", "office-ui/office-ui.css", "office-ui/home/home.css"]) {
      await page.addStyleTag({ content: await readFile(resolve(shared, file), "utf8") });
    }
    await page.addScriptTag({ content: bundle.outputFiles[0].text });
    const brand = page.locator(".oui-frame__title");
    await brand.waitFor({ state: "visible" });
    expect(await brand.evaluate((node) => node.getBoundingClientRect().width)).toBeGreaterThan(30);

    const appearance = (mode: "light" | "dark") => page.evaluate((value) => {
      const { dataset, style } = document.documentElement;
      dataset.studioV2 = "true";
      dataset.studioTheme = value;
      style.setProperty("--matrix-color-scheme", value);
      style.setProperty("--matrix-bg", value === "dark" ? "rgb(18, 19, 20)" : "rgb(247, 248, 249)");
      style.setProperty("--matrix-primary", value === "dark" ? "rgb(160, 202, 143)" : "rgb(65, 92, 48)");
    }, mode);
    const frame = page.locator(".oui-frame");
    const create = page.getByRole("button", { name: "New document" });
    const navigation = page.getByRole("navigation", { name: "Docs home" });
    for (const mode of ["dark", "light"] as const) {
      await appearance(mode);
      const accent = mode === "dark" ? "rgb(160, 202, 143)" : "rgb(65, 92, 48)";
      expect(await brand.evaluate((node) => node.getBoundingClientRect().width)).toBeLessThanOrEqual(1);
      expect(await frame.evaluate((node) => getComputedStyle(node).colorScheme)).toBe(mode);
      expect(await frame.evaluate((node) => getComputedStyle(node).backgroundColor)).toBe(mode === "dark" ? "rgb(18, 19, 20)" : "rgb(247, 248, 249)");
      expect(await create.evaluate((node) => getComputedStyle(node).backgroundColor)).toBe(accent);
      expect(await create.isVisible()).toBe(true);
      expect(await navigation.isVisible()).toBe(true);
      await page.getByRole("button", { name: /Open…/ }).click();
      const chooseFile = page.getByRole("dialog").getByRole("button", { name: "Choose file" });
      expect(await chooseFile.evaluate((node) => getComputedStyle(node).backgroundColor)).toBe(accent);
      await page.keyboard.press("Escape");
    }
    await page.getByRole("button", { name: /Pinned/ }).click();
    expect(await page.getByRole("heading", { name: "Pinned" }).isVisible()).toBe(true);

    await page.setViewportSize({ width: 1132, height: 800 });
    expect(await navigation.locator("ul").evaluate((node) => getComputedStyle(node).flexDirection)).toBe("column");

    await page.evaluate(() => { delete document.documentElement.dataset.studioV2; });
    expect(await brand.evaluate((node) => node.getBoundingClientRect().width)).toBeGreaterThan(30);
  } finally {
    await browser.close();
  }
});
