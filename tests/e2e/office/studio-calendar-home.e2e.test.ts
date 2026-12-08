import { readFile } from "node:fs/promises";
import { resolve } from "node:path";
import { build } from "esbuild";
import { chromium } from "playwright";
import { expect, it } from "vitest";

const root = resolve(__dirname, "../../..");
const shared = "home/apps/_shared";

it("keeps Calendar Today under its prompt and day controls reachable in a narrow Studio tab", async () => {
  const bundle = await build({
    absWorkingDir: root,
    stdin: {
      resolveDir: root,
      loader: "tsx",
      contents: `
        import { createRoot } from "react-dom/client";
        import { CalendarApp } from "./home/apps/calendar/src/ui/CalendarApp";
        import { createCalendarStore } from "./home/apps/calendar/src/model/store";
        const now = () => Date.parse("2026-12-08T10:00:00.000Z");
        const store = createCalendarStore({ now, connect: async () => [] });
        createRoot(document.querySelector("#root")).render(
          <CalendarApp store={store} now={now} officeBridge={{ features: { office_v2: true } }} />
        );`,
    },
    loader: { ".css": "empty", ".png": "dataurl" },
    jsx: "automatic",
    bundle: true,
    write: false,
  });
  const browser = await chromium.launch({ executablePath: process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE });
  try {
    const page = await browser.newPage({ viewport: { width: 1132, height: 800 } });
    await page.setContent('<!doctype html><html data-app="calendar" data-studio-v2><head></head><body style="margin:0"><div id="root"></div></body></html>');
    for (const file of [
      `${shared}/matrix-brand.css`, `${shared}/office-ui/office-ui.css`, `${shared}/office-ui/home/home.css`,
      "home/apps/calendar/src/styles.css", "home/apps/calendar/src/ui/home/calendar-home.css",
    ]) {
      await page.addStyleTag({ content: await readFile(resolve(root, file), "utf8") });
    }
    await page.addScriptTag({ content: bundle.outputFiles[0].text });

    const prompt = page.locator(".cal-home__rabbit");
    const today = page.getByRole("region", { name: /^Today/ });
    await today.waitFor({ state: "visible" });
    const promptBottom = await prompt.evaluate((node) => node.getBoundingClientRect().bottom);
    const todayTop = await today.evaluate((node) => node.getBoundingClientRect().top);
    expect(todayTop - promptBottom).toBeLessThan(32);

    await page.setViewportSize({ width: 650, height: 760 });
    const agenda = page.getByRole("navigation", { name: "Calendar home" }).getByRole("button", { name: "Agenda" });
    await agenda.click({ timeout: 2_000 });
    expect(await page.getByRole("toolbar", { name: "Calendar" }).isVisible()).toBe(true);
  } finally {
    await browser.close();
  }
});
