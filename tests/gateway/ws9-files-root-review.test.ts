import { afterEach, describe, expect, it, vi } from "vitest";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { escapeGlobLiteral } from "../../packages/gateway/src/files/text-search.js";

/** D9 B3/B4 review notes: glob-escaped exclusions, and a move to Trash across drives says so. */
describe("text search exclusion globs", () => {
  it("escapes glob metacharacters so an excluded name matches only itself", () => {
    expect(escapeGlobLiteral("projects/[secret]*{a,b}?!")).toBe("projects/\\[secret\\]\\*\\{a,b\\}\\?\\!");
    expect(escapeGlobLiteral(".config/matrix-node")).toBe(".config/matrix-node");
  });
});

const fsActual = await vi.importActual<typeof import("node:fs/promises")>("node:fs/promises");
vi.mock("node:fs/promises", async () => {
  const actual = await vi.importActual<typeof import("node:fs/promises")>("node:fs/promises");
  return { ...actual, rename: vi.fn(actual.rename) };
});
const fsMocked = await import("node:fs/promises");
const { fileDelete } = await import("../../packages/gateway/src/trash.js");

let home = "";
afterEach(() => { vi.mocked(fsMocked.rename).mockImplementation(fsActual.rename); if (home) rmSync(home, { recursive: true, force: true }); home = ""; });

describe("Move to Trash across drives", () => {
  it("says the item can't go to Trash on another drive, and leaves it in place", async () => {
    home = mkdtempSync(join(tmpdir(), "ws9-trash-exdev-"));
    mkdirSync(join(home, "state"), { recursive: true });
    writeFileSync(join(home, "notes.md"), "x");
    vi.mocked(fsMocked.rename).mockImplementation(async (from, to) => {
      if (String(to).includes("/.trash/") && !String(to).endsWith(".manifest.json")) throw Object.assign(new Error("cross-device"), { code: "EXDEV" });
      return fsActual.rename(from, to);
    });
    const result = await fileDelete(home, "notes.md", { withUndo: true, trashHome: join(home, "state") });
    expect(result).toMatchObject({ ok: false, code: "trash_other_drive", status: 409 });
    expect(result.error).toBe("This can't go to Trash because it's on another drive.");
    expect((await import("node:fs")).existsSync(join(home, "notes.md"))).toBe(true);
  });
});
