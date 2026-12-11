import { readFile, readdir } from "node:fs/promises";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

const ROOT = join(import.meta.dirname, "../../../home/apps/_shared/office-ui");
const HEX = /#[0-9a-fA-F]{3,8}\b/g;
const RAW_COLOR = /\b(?:rgba?|hsla?)\(/g;

async function cssFiles(): Promise<string[]> {
  const top = (await readdir(ROOT)).filter((name) => name.endsWith(".css")).map((name) => join(ROOT, name));
  const home = (await readdir(join(ROOT, "home"))).filter((name) => name.endsWith(".css")).map((name) => join(ROOT, "home", name));
  return [...top, ...home];
}

describe("office CSS uses theme tokens only (spec 2788 HOME-6)", () => {
  // Fault: a hard-coded colour makes a dark frame (H.1d–H.4d) render light parts.
  it("has no hex or raw colour literals", async () => {
    const files = await cssFiles();
    expect(files.length).toBeGreaterThanOrEqual(3);
    for (const file of files) {
      const css = await readFile(file, "utf8");
      expect({ file, hex: css.match(HEX) ?? [], raw: css.match(RAW_COLOR) ?? [] }).toEqual({ file, hex: [], raw: [] });
    }
  });
});
