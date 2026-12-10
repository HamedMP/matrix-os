import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
// @ts-expect-error plain ESM script without types
import { checkViewImports } from "../../scripts/review/check-view-imports.mjs";

type Result = { violations: string[]; warnings: string[]; counts: Record<string, number>; scanned: number };
const roots: string[] = [];
async function tree(files: Record<string, string>) {
  const root = await mkdtemp(join(tmpdir(), "view-imports-"));
  roots.push(root);
  for (const [path, content] of Object.entries(files)) {
    await mkdir(dirname(join(root, path)), { recursive: true });
    await writeFile(join(root, path), content);
  }
  return root;
}
const run = (root: string, baseline: Record<string, number> = {}, extra: Record<string, unknown> = {}) =>
  checkViewImports({ root, baseline, ...extra }) as Promise<Result>;

afterEach(async () => { await Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true }))); });

// Fault: a Studio view reaches the gateway directly, bypassing scopes, audit and the SDK error table.
describe("view import boundary", () => {
  it("fails a raw /api fetch, a store import, ipc-contract and window.matrixDesktop in strict paths", async () => {
    const root = await tree({
      "packages/ui/src/studio/a.tsx": 'const r = await fetch("/api/chats");\n',
      "packages/ui/src/view-picker/b.ts": 'import { useDesktop } from "@/stores/desktop-mode";\n',
      "desktop/src/renderer/src/features/studio/c.ts": 'import type { X } from "../../../shared/ipc-contract";\nwindow.matrixDesktop.open();\n',
      "shell/src/components/studio/d.tsx": "new WebSocket(`/ws/terminal/tab`);\n",
    });
    const result = await run(root);
    expect(result.violations.map((v) => v.split(" ")[0]).sort()).toEqual(["[desktop-ipc]", "[ipc-contract]", "[raw-api-fetch]", "[raw-api-fetch]", "[renderer-store]"]);
  });

  it("passes client imports and comments that mention /api/", async () => {
    const root = await tree({
      "packages/ui/src/studio/ok.tsx": 'import { createMatrixClient } from "@matrix-os/client";\n// fetch("/api/old") was here\n',
    });
    expect((await run(root)).violations).toEqual([]);
  });

  it("ratchets counts: an increase fails, a decrease warns to lower the baseline", async () => {
    const root = await tree({ "packages/ui/src/legacy.ts": 'fetch("/api/a");\nfetch("/api/b");\n' });
    expect((await run(root, { "packages/ui/src/legacy.ts": 2 })).violations).toEqual([]);
    expect((await run(root, { "packages/ui/src/legacy.ts": 1 })).violations[0]).toMatch(/^\[ratchet\] packages\/ui\/src\/legacy.ts: 2/);
    expect((await run(root, { "packages/ui/src/legacy.ts": 3 })).warnings[0]).toMatch(/lower the baseline/);
  });

  it("refuses an empty strict set (no vacuous pass)", async () => {
    const root = await tree({});
    expect((await run(root, {}, { strictPaths: [] })).violations).toEqual(["No strict paths are configured (a vacuous pass is not allowed)"]);
  });

  // D14 option B: these Studio terminal views reach the gateway and renderer stores only through the host adapters.
  it("keeps the Studio terminal views at zero direct API/store uses", async () => {
    const root = join(__dirname, "../..");
    const files = [
      "shell/src/components/studio/use-web-studio-terminals.ts",
      "shell/src/components/studio/web-end-terminal.tsx",
      "shell/src/components/studio/web-terminal-row-menu.ts",
      "shell/src/components/studio/use-web-studio-apps.ts",
      "shell/src/components/studio/WebStudio.tsx",
      "desktop/src/renderer/src/features/studio/StudioTerminalPanes.tsx",
      "desktop/src/renderer/src/features/studio/terminal-row-menu.ts",
    ];
    const result = await run(root, {});
    expect(result.scanned).toBeGreaterThan(files.length);
    expect(Object.fromEntries(files.map((file) => [file, result.counts[file] ?? 0]))).toEqual(Object.fromEntries(files.map((file) => [file, 0])));
  });

  it("is clean on this repository against its baseline", async () => {
    const { readFile } = await import("node:fs/promises");
    const root = join(__dirname, "../..");
    const baseline = JSON.parse(await readFile(join(root, "scripts/review/view-import-baseline.json"), "utf8")).files;
    const result = await run(root, baseline);
    expect(result.scanned).toBeGreaterThan(0);
    expect(result.violations).toEqual([]);
  });
});
