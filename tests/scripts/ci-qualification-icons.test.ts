import { createHash } from "node:crypto";
import { createRequire } from "node:module";
import { mkdtemp, mkdir, readFile, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, resolve } from "node:path";
import { afterEach, describe, expect, it } from "vitest";

const root = resolve(import.meta.dirname, "../..");
const requireShell = createRequire(resolve(root, "shell/package.json"));
const packagePath = requireShell.resolve("@hugeicons/core-free-icons/package.json");
const metadata = JSON.parse(await readFile(packagePath, "utf8"));
const barrel = resolve(dirname(packagePath), metadata.module);
const exports = new Map<string, string>();
for (const match of (await readFile(barrel, "utf8")).matchAll(/export \{([^}]+)\} from ['"]([^'"]+)['"]/g)) {
  for (const name of match[1].matchAll(/\bas\s+(\w+)/g)) exports.set(name[1], resolve(dirname(barrel), match[2]));
}
const owned: string[] = [];
afterEach(async () => { await Promise.all(owned.splice(0).map((path) => rm(path, { recursive: true, force: true }))); });

async function fixture() {
  const repo = await mkdtemp(resolve(tmpdir(), "matrix-icon-inventory-")); owned.push(repo);
  const sources = {
    "shell/src/lib/hugeicons.tsx": 'import { AddCircleIcon, ArrowUpIcon } from "@hugeicons/core-free-icons";',
    "shell/src/components/Widget.tsx": 'import { ArrowUp02Icon } from "@hugeicons/core-free-icons";',
    "packages/ui/src/widget.tsx": 'import { Calendar03Icon as Calendar } from "@hugeicons/core-free-icons";',
    "tests/unused.test.ts": 'import { UnusedIcon } from "@hugeicons/core-free-icons";',
  };
  const tracked: Record<string, [string, string, number]> = {};
  for (const [path, source] of Object.entries(sources)) {
    await mkdir(dirname(resolve(repo, path)), { recursive: true }); await writeFile(resolve(repo, path), source);
    const data = Buffer.from(source);
    tracked[path] = ["100644", createHash("sha1").update(`blob ${data.length}\0`).update(data).digest("hex"), data.length];
  }
  await writeFile(resolve(repo, "shell/package.json"), '{"type":"module"}');
  await symlink(resolve(root, "shell/node_modules"), resolve(repo, "shell/node_modules"), "dir");
  const names = ["AddCircleIcon", "ArrowUp02Icon", "ArrowUpIcon", "Calendar03Icon"].sort();
  const inventory = { tracked, icons: names, tools: { next: requireShell("next/package.json").version, icons: metadata.version } };
  const tracePath = resolve(repo, "trace");
  const trace = (leaves: string[]) => writeFile(tracePath, JSON.stringify([
    { name: "build-module", tags: { name: `__barrel_optimize__?names=${names.join(",")}!=!${barrel}` } },
    ...leaves.map((name) => ({ name: "build-module", tags: { name: exports.get(name) } })),
  ]));
  return { repo, names, inventory, trace, tracePath };
}

describe("source-bound production icon qualification", () => {
  it("uses actual Next optimization and SVG rendering for shell and shared UI imports", async () => {
    const f = await fixture(); await f.trace(f.names);
    const { verifyIconSmoke } = await import("../../scripts/ci/qualification/smoke.mjs");
    const report = await verifyIconSmoke(f.repo, f.tracePath, f.repo, f.inventory);
    expect(report).toMatchObject({ comparedExports: 4, svgRenderComparisons: 4, negativeAliasControl: "rejected", missingExportControl: "rejected", trace: { uniqueIconLeaves: 4 } });
  });
  it("rejects a genuinely unused installed icon even when its leaf count fits the budget", async () => {
    const f = await fixture();
    const unused = [...exports.keys()].find((name) => !f.names.some((expected) => exports.get(expected) === exports.get(name)))!;
    await f.trace([unused]);
    const { verifyIconSmoke } = await import("../../scripts/ci/qualification/smoke.mjs");
    await expect(verifyIconSmoke(f.repo, f.tracePath, f.repo, f.inventory)).rejects.toThrow("unused icon leaves");
  });
  it("rejects a frozen inventory that omits a legitimate shared UI import", async () => {
    const f = await fixture(); await f.trace(f.names); f.inventory.icons.pop();
    const { verifyIconSmoke } = await import("../../scripts/ci/qualification/smoke.mjs");
    await expect(verifyIconSmoke(f.repo, f.tracePath, f.repo, f.inventory)).rejects.toThrow("Candidate source icon inventory differs");
  });
  it("rejects missing, escaping, and nonregular frozen source paths", async () => {
    const f = await fixture(); await f.trace(f.names);
    const { verifyIconSmoke } = await import("../../scripts/ci/qualification/smoke.mjs");
    for (const tracked of [undefined, {}, { ...f.inventory.tracked, "packages/ui/src/../escape.ts": ["100644", "1".repeat(40), 0] }, { ...f.inventory.tracked, "packages/ui/src/link.ts": ["120000", "1".repeat(40), 0] }]) {
      await expect(verifyIconSmoke(f.repo, f.tracePath, f.repo, { ...f.inventory, tracked })).rejects.toThrow("Invalid icon source inventory");
    }
  });
});
