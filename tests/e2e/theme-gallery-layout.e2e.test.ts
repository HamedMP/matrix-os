import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { resolve } from "node:path";
import { compile } from "@tailwindcss/node";
import { Scanner } from "@tailwindcss/oxide";
import { chromium, type Locator } from "playwright";
import { expect, it } from "vitest";
import { BUILTIN_THEMES, type ThemeSummary } from "@matrix-os/contracts/theme-file";
import { ThemeGallery } from "../../packages/ui/src/theme-gallery";

const root = resolve(__dirname, "../..");
const gallery = renderToStaticMarkup(createElement(ThemeGallery, {
  themes: {
    skipped: 0,
    items: BUILTIN_THEMES.map((theme): ThemeSummary => ({
      ...theme, source: "builtin", status: "ok",
      has: { chrome: true, terminal: true, editor: true },
    })),
  },
  active: { themeId: "matrix", mode: "light", accent: null, revision: 1, fellBack: false },
  onApply() {},
}));

function cardBounds(cards: Locator) {
  return cards.evaluateAll(elements => elements.map(element => {
    const { top, bottom, left, right, width } = element.getBoundingClientRect();
    return { top, bottom, left, right, width };
  }));
}

it.each([
  ["Web", "shell/src/app/globals.css"],
  ["Electron", "desktop/src/renderer/src/design/index.css"],
])("%s Appearance fits theme and mode cards to the available panel width", async (host, stylesheet) => {
  const tailwind = await compile(`@import "./${stylesheet}";`, { base: root, onDependency() {} });
  const css = tailwind.build(new Scanner({ sources: tailwind.sources }).scan());
  const browser = await chromium.launch({ executablePath: process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE });
  try {
    const page = await browser.newPage({ viewport: { width: 1200, height: 900 } });
    await page.setContent(`<!doctype html><style>${css}</style><main>${gallery}</main>`);
    for (const [width, columns] of [[720, 4], [560, 3], [400, 2], [280, 1]]) {
      await page.locator("main").evaluate((panel, pixels) => {
        panel.style.width = `${pixels}px`;
      }, width);
      const tiles = await cardBounds(page.getByRole("button", { name: /^Theme:/ }));
      const modes = await cardBounds(page.getByRole("radio"));
      if (width === 720) {
        const previews = page.getByRole("radio").locator('[aria-hidden="true"]').filter({ has: page.locator("span") });
        const previewBoxes = await cardBounds(previews);
        expect(previewBoxes).toHaveLength(3);
        for (const box of previewBoxes) expect(box.bottom - box.top).toBe(120);
        const backgrounds = () => previews.evaluateAll(nodes => nodes.map(node => getComputedStyle(node).backgroundColor));
        for (const colorScheme of ["light", "dark"] as const) {
          await page.emulateMedia({ colorScheme });
          const [light, dark, system] = await backgrounds();
          expect(light).not.toBe(dark);
          expect(system).toBe(colorScheme === "dark" ? dark : light);
        }
      }
      const firstRow = tiles.filter(tile => tile.top === tiles[0].top);
      expect(firstRow).toHaveLength(columns);
      for (const tile of tiles) expect(tile.width).toBeCloseTo((width - 10 * (columns - 1)) / columns, 1);
      expect(tiles[columns].top - tiles[0].bottom).toBeCloseTo(10, 1);
      firstRow.slice(1).forEach((tile, index) => {
        expect(tile.left - firstRow[index].right).toBeCloseTo(10, 1);
      });
      expect(modes).toHaveLength(3);
      for (const card of modes) expect(card.width).toBeCloseTo((width - 24) / 3, 1);
      expect(modes[1].left - modes[0].right).toBeCloseTo(12, 1);
      expect(modes[2].left - modes[1].right).toBeCloseTo(12, 1);
      const output = process.env.MATRIX_EVIDENCE_DIR;
      if (output) await page.locator("main").screenshot({ path: resolve(output, `${host}-${width}.png`) });
    }
  } finally {
    await browser.close();
  }
});
