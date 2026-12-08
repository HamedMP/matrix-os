import { readdir, readFile } from "node:fs/promises";
import { join, relative, resolve } from "node:path";
import { describe, expect, it } from "vitest";

const root = resolve(import.meta.dirname, "../../..");
const STORE_CSS = join(root, "packages/ui/src/store/store.css");
const SEARCH_ROOTS = ["packages/ui/src", "desktop/src/renderer/src", "shell/src"].map(dir => join(root, dir));

async function cssFiles(dir: string): Promise<string[]> {
  const entries = await readdir(dir, { withFileTypes: true });
  const nested = await Promise.all(entries.map(entry => {
    const path = join(dir, entry.name);
    if (entry.isDirectory()) return entry.name === "node_modules" ? [] : cssFiles(path);
    return entry.name.endsWith(".css") ? [path] : [];
  }));
  return nested.flat();
}

/** Class names a stylesheet defines rules for (comments and custom-property names stripped). */
function classSelectors(css: string): Set<string> {
  const withoutComments = css.replace(/\/\*[\s\S]*?\*\//g, "");
  const selectors = withoutComments.replace(/\{[^{}]*\}/g, "{}").split("{}").join(" ");
  return new Set([...selectors.matchAll(/(?<![\w-])\.(-?[A-Za-z_][\w-]*)/g)].map(match => match[1]!));
}

describe("Matrix Store CSS namespace", () => {
  it("defines no class another stylesheet styles too, so neither surface restyles the other", async () => {
    // The Shortcuts settings page shipped `.mxs-row { padding: 18px 0 }` while the Store also used `mxs-`; the
    // Store's rows were 102 px tall in Studio. The Store's classes now use `mxst-`.
    const store = classSelectors(await readFile(STORE_CSS, "utf8"));
    expect(store.size).toBeGreaterThan(20);
    const shared = new Set(["matrix-store"]);
    const collisions: string[] = [];
    for (const file of (await Promise.all(SEARCH_ROOTS.map(cssFiles))).flat()) {
      if (file === STORE_CSS) continue;
      for (const name of classSelectors(await readFile(file, "utf8"))) {
        if (store.has(name) && !shared.has(name) && name.startsWith("mx")) collisions.push(`.${name} in ${relative(root, file)}`);
      }
    }
    expect(collisions).toEqual([]);
  });
});
