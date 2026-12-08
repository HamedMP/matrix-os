import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { existsSync, linkSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, renameSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { Hono } from "hono";
import { strToU8, unzipSync, zipSync } from "fflate";
import { FILE_EXTRACT_MAX_RATIO, planBatchRename } from "@matrix-os/contracts";
import { compressFiles, extractArchive, FileJobError } from "../../packages/gateway/src/file-jobs/archive.js";
import { batchRename, moveWithoutReplacing, recoverBatchRenames } from "../../packages/gateway/src/file-jobs/batch-rename.js";
import { registerFileJobRoutes } from "../../packages/gateway/src/file-jobs/routes.js";

// Detects: zip-slip, symlink and zip-bomb archives writing outside or flooding the home,
// a crashed batch rename leaving half-renamed files, and job routes without their limits.

/** A zip whose central directory marks `name` as a Unix symlink (mode 0o120777). */
function zipWithSymlink(name: string, target: string): Uint8Array {
  const bytes = zipSync({ [name]: [strToU8(target), { level: 0 }] });
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  for (let offset = bytes.byteLength - 22; offset >= 0; offset -= 1) {
    if (view.getUint32(offset, true) !== 0x06054b50) continue;
    const central = view.getUint32(offset + 16, true);
    view.setUint16(central + 4, (3 << 8) | 20, true); // made by Unix
    view.setUint32(central + 38, (0o120777 << 16) >>> 0, true);
    break;
  }
  return bytes;
}

describe("WS-9 B3 file jobs: compress and extract", () => {
  let home: string;
  beforeEach(() => {
    home = mkdtempSync(join(tmpdir(), "ws9-jobs-"));
    mkdirSync(join(home, "docs/sub"), { recursive: true });
    writeFileSync(join(home, "docs/a.md"), "# A\n");
    writeFileSync(join(home, "docs/sub/b.md"), "# B\n");
  });
  afterEach(() => rmSync(home, { recursive: true, force: true }));

  it("compresses a folder next to it and extracts it into a new folder", async () => {
    const zipped = await compressFiles(home, ["docs/a.md", "docs/sub"]);
    expect(zipped).toBe("docs/Archive.zip");
    const entries = Object.keys(unzipSync(readFileSync(join(home, zipped)))).sort();
    expect(entries).toEqual(["a.md", "sub/b.md"]);
    const single = await compressFiles(home, ["docs/a.md"]);
    expect(single).toBe("docs/a.md.zip");
    const folder = await extractArchive(home, zipped);
    expect(folder).toBe("docs/Archive");
    expect(readFileSync(join(home, "docs/Archive/sub/b.md"), "utf8")).toBe("# B\n");
    // A second extract never overwrites the first.
    expect(await extractArchive(home, zipped)).toBe("docs/Archive 2");
  });

  it("rejects an archive with ../evil, writing nothing", async () => {
    writeFileSync(join(home, "evil.zip"), zipSync({ "../evil.txt": strToU8("x"), "ok.txt": strToU8("ok") }));
    await expect(extractArchive(home, "evil.zip")).rejects.toMatchObject({ code: "unsafe_archive" });
    expect(existsSync(join(home, "..", "evil.txt"))).toBe(false);
    expect(readdirSync(home).filter((name) => name !== "docs" && name !== "evil.zip")).toEqual([]);
  });

  it("rejects an archive with a symlink entry", async () => {
    writeFileSync(join(home, "link.zip"), zipWithSymlink("link", "/etc/passwd"));
    await expect(extractArchive(home, "link.zip")).rejects.toMatchObject({ code: "unsafe_archive" });
  });

  it(`rejects an archive that would expand more than ${FILE_EXTRACT_MAX_RATIO}:1`, async () => {
    writeFileSync(join(home, "bomb.zip"), zipSync({ "zeros.bin": new Uint8Array(4 * 1024 * 1024) }, { level: 9 }));
    await expect(extractArchive(home, "bomb.zip")).rejects.toMatchObject({ code: "too_large" });
    expect(existsSync(join(home, "bomb"))).toBe(false);
  });

  it("refuses paths outside the home and denied paths", async () => {
    await expect(compressFiles(home, ["../etc"])).rejects.toBeInstanceOf(FileJobError);
    await expect(extractArchive(home, "../x.zip")).rejects.toBeInstanceOf(FileJobError);
  });
});

describe("WS-9 B3 batch rename", () => {
  let home: string;
  beforeEach(() => {
    home = mkdtempSync(join(tmpdir(), "ws9-rename-"));
    mkdirSync(join(home, "shots"));
    for (const name of ["a.png", "b.png", "c.png", "d.png", "e.png"]) writeFileSync(join(home, "shots", name), name);
  });
  afterEach(() => rmSync(home, { recursive: true, force: true }));

  const plan = () => planBatchRename(["a.png", "b.png", "c.png", "d.png", "e.png"], { find: "", replace: "", number: true }).renames;

  it("plans names in order and refuses collisions", () => {
    expect(plan()[0]).toEqual({ from: "a.png", to: "a 1.png" });
    expect(planBatchRename(["a.txt", "b.txt"], { find: "a", replace: "b", number: false }).problem).toBe("duplicate");
    expect(planBatchRename(["a.txt"], { find: "a", replace: "x/", number: false }).problem).toBe("invalid");
  });

  it("renames every file, and swaps work", async () => {
    expect(await batchRename(home, "shots", plan())).toBe(5);
    expect(readdirSync(join(home, "shots")).sort()).toEqual(["a 1.png", "b 2.png", "c 3.png", "d 4.png", "e 5.png"]);
    await batchRename(home, "shots", [{ from: "a 1.png", to: "b 2.png" }, { from: "b 2.png", to: "a 1.png" }]);
    expect(readFileSync(join(home, "shots", "a 1.png"), "utf8")).toBe("b.png");
  });

  it("rolls back the first 3 of 5 renames on the next start after a crash", async () => {
    let calls = 0;
    const crashing = { rename: async (from: string, to: string) => {
      calls += 1;
      // The process dies during the 4th step: nothing after it runs, not even the rollback.
      if (calls === 4) return new Promise<void>(() => undefined);
      const { rename } = await import("node:fs/promises");
      return rename(from, to);
    } };
    void batchRename(home, "shots", plan(), crashing);
    await new Promise((resolve) => setTimeout(resolve, 100));
    expect(readdirSync(join(home, "shots")).sort()).not.toEqual(["a.png", "b.png", "c.png", "d.png", "e.png"]);
    expect(await recoverBatchRenames(home)).toBe(true);
    expect(readdirSync(join(home, "shots")).sort()).toEqual(["a.png", "b.png", "c.png", "d.png", "e.png"]);
    expect(await recoverBatchRenames(home)).toBe(false);
  });

  it("never swaps files back when a recovery is itself interrupted", async () => {
    // A swap: a 1.png <-> b 2.png after the first batch.
    await batchRename(home, "shots", plan());
    let calls = 0;
    const crashing = { rename: async (from: string, to: string) => {
      calls += 1;
      if (calls === 3) return new Promise<void>(() => undefined);
      const { rename } = await import("node:fs/promises");
      return rename(from, to);
    } };
    void batchRename(home, "shots", [{ from: "a 1.png", to: "b 2.png" }, { from: "b 2.png", to: "a 1.png" }], crashing);
    await new Promise((resolve) => setTimeout(resolve, 100));
    // The recovery stops after its first restore; a second recovery must finish without re-applying steps.
    let recoveries = 0;
    const flaky = { rename: async (from: string, to: string) => {
      recoveries += 1;
      if (recoveries === 2) throw new Error("crash during recovery");
      const { rename } = await import("node:fs/promises");
      return rename(from, to);
    } };
    await expect(recoverBatchRenames(home, flaky)).rejects.toThrow();
    expect(await recoverBatchRenames(home)).toBe(true);
    expect(readFileSync(join(home, "shots", "a 1.png"), "utf8")).toBe("a.png");
    expect(readFileSync(join(home, "shots", "b 2.png"), "utf8")).toBe("b.png");
  });

  it("never replaces a file created at a target while the batch is running, and puts every source back", async () => {
    // A terminal creates "a 1.png" after the preflight, right before the batch moves its first file there.
    let created = false;
    const racing = { rename: async (from: string, to: string) => {
      if (!created && to.endsWith("/a 1.png")) {
        created = true;
        writeFileSync(to, "theirs");
      }
      return moveWithoutReplacing(from, to);
    } };
    await expect(batchRename(home, "shots", plan(), racing)).rejects.toMatchObject({ code: "conflict" });
    expect(readFileSync(join(home, "shots", "a 1.png"), "utf8")).toBe("theirs");
    expect(readdirSync(join(home, "shots")).sort()).toEqual(["a 1.png", "a.png", "b.png", "c.png", "d.png", "e.png"]);
    expect(readFileSync(join(home, "shots", "a.png"), "utf8")).toBe("a.png");
    expect(existsSync(join(home, "system/file-jobs/rename-journal.json"))).toBe(false);
  });

  it("never replaces a folder created at a target while the batch is running", async () => {
    mkdirSync(join(home, "shots", "old"));
    writeFileSync(join(home, "shots", "old", "keep.txt"), "mine");
    const racing = { rename: async (from: string, to: string) => {
      if (to.endsWith("/new") && !existsSync(to)) {
        mkdirSync(to);
        writeFileSync(join(to, "theirs.txt"), "theirs");
      }
      return moveWithoutReplacing(from, to);
    } };
    await expect(batchRename(home, "shots", [{ from: "old", to: "new" }], racing)).rejects.toMatchObject({ code: "conflict" });
    expect(readFileSync(join(home, "shots", "new", "theirs.txt"), "utf8")).toBe("theirs");
    expect(readFileSync(join(home, "shots", "old", "keep.txt"), "utf8")).toBe("mine");
  });

  it("renames a symlink as a symlink, and still never onto a taken name", async () => {
    symlinkSync("a.png", join(home, "shots", "link.png"));
    await batchRename(home, "shots", [{ from: "link.png", to: "alias.png" }]);
    expect(lstatSync(join(home, "shots", "alias.png")).isSymbolicLink()).toBe(true);
    expect(readFileSync(join(home, "shots", "alias.png"), "utf8")).toBe("a.png");
    await expect(moveWithoutReplacing(join(home, "shots", "alias.png"), join(home, "shots", "b.png"))).rejects.toMatchObject({ code: "conflict" });
    expect(readFileSync(join(home, "shots", "b.png"), "utf8")).toBe("b.png");
  });

  it("recovery keeps a file created at a source path and restores the original beside it", async () => {
    let calls = 0;
    const crashing = { rename: async (from: string, to: string) => {
      calls += 1;
      if (calls === 4) return new Promise<void>(() => undefined);
      const { rename } = await import("node:fs/promises");
      return rename(from, to);
    } };
    void batchRename(home, "shots", plan(), crashing);
    await new Promise((resolve) => setTimeout(resolve, 100));
    // While the gateway is down, something writes a new file at a name the batch had moved away.
    writeFileSync(join(home, "shots", "a.png"), "theirs");
    expect(await recoverBatchRenames(home)).toBe(true);
    expect(readFileSync(join(home, "shots", "a.png"), "utf8")).toBe("theirs");
    expect(readFileSync(join(home, "shots", "a (recovered).png"), "utf8")).toBe("a.png");
    expect(readdirSync(join(home, "shots")).sort()).toEqual(["a (recovered).png", "a.png", "b.png", "c.png", "d.png", "e.png"]);
  });

  it("recovery leaves a foreign file at a target alone and finishes a move a crash cut in half", async () => {
    // The crash lands between the two halves of the first commit: the file is linked at its target and still at its temporary name.
    let calls = 0;
    const crashing = { rename: async (from: string, to: string) => {
      calls += 1;
      if (calls === 3) {
        linkSync(from, to);
        return new Promise<void>(() => undefined);
      }
      return moveWithoutReplacing(from, to);
    } };
    void batchRename(home, "shots", [{ from: "a.png", to: "x.png" }, { from: "b.png", to: "y.png" }], crashing);
    await new Promise((resolve) => setTimeout(resolve, 100));
    expect(await recoverBatchRenames(home)).toBe(true);
    expect(readdirSync(join(home, "shots")).sort()).toEqual(["a.png", "b.png", "c.png", "d.png", "e.png"]);

    // A committed target that was since replaced by someone else's file is not moved back.
    calls = 0;
    const crashingLater = { rename: async (from: string, to: string) => {
      calls += 1;
      if (calls === 4) return new Promise<void>(() => undefined);
      return moveWithoutReplacing(from, to);
    } };
    void batchRename(home, "shots", [{ from: "a.png", to: "x.png" }, { from: "b.png", to: "y.png" }], crashingLater);
    await new Promise((resolve) => setTimeout(resolve, 100));
    writeFileSync(join(home, "theirs.tmp"), "theirs");
    renameSync(join(home, "theirs.tmp"), join(home, "shots", "x.png"));
    expect(await recoverBatchRenames(home)).toBe(true);
    expect(readFileSync(join(home, "shots", "x.png"), "utf8")).toBe("theirs");
    expect(readFileSync(join(home, "shots", "b.png"), "utf8")).toBe("b.png");
    expect(readdirSync(join(home, "shots")).sort()).toEqual(["b.png", "c.png", "d.png", "e.png", "x.png"]);
  });

  it("refuses a target that already exists and a missing source", async () => {
    writeFileSync(join(home, "shots", "taken.png"), "x");
    await expect(batchRename(home, "shots", [{ from: "a.png", to: "taken.png" }])).rejects.toMatchObject({ code: "conflict" });
    await expect(batchRename(home, "shots", [{ from: "nope.png", to: "z.png" }])).rejects.toMatchObject({ code: "not_found" });
    expect(readdirSync(join(home, "shots"))).toContain("a.png");
  });
});

describe("WS-9 B3 file job routes", () => {
  let home: string;
  let app: Hono;
  beforeEach(() => {
    home = mkdtempSync(join(tmpdir(), "ws9-jobroutes-"));
    writeFileSync(join(home, "a.md"), "a");
    app = new Hono();
    registerFileJobRoutes(app, { homePath: home, enabled: () => true, ownerOf: () => "owner-1" });
  });
  afterEach(() => rmSync(home, { recursive: true, force: true }));
  const post = (path: string, body: unknown) => app.request(path, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });

  it("compresses, extracts and renames through the API, and validates input", async () => {
    const compressed = await post("/api/files/jobs/compress", { paths: ["a.md"] });
    expect(compressed.status).toBe(200);
    expect(await compressed.json()).toEqual({ ok: true, path: "a.md.zip" });
    expect((await post("/api/files/jobs/extract", { path: "a.md.zip" })).status).toBe(200);
    expect((await post("/api/files/jobs/batch-rename", { folder: "", renames: [{ from: "a.md", to: "b.md" }] })).status).toBe(200);
    expect(existsSync(join(home, "b.md"))).toBe(true);
    expect((await post("/api/files/jobs/compress", { paths: [] })).status).toBe(400);
    expect((await post("/api/files/jobs/batch-rename", { folder: "", renames: [{ from: "b.md", to: "../x" }] })).status).toBe(400);
  });

  it("answers 503 when the feature is off", async () => {
    const off = new Hono();
    registerFileJobRoutes(off, { homePath: home, enabled: () => false, ownerOf: () => "owner-1" });
    expect((await off.request("/api/files/jobs/compress", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ paths: ["a.md"] }) })).status).toBe(503);
  });

  it("reports each job's kind and outcome for product analytics, without paths", async () => {
    const events: Array<[string, string]> = [];
    const tracked = new Hono();
    registerFileJobRoutes(tracked, { homePath: home, enabled: () => true, ownerOf: () => "owner-1", onJob: (kind, outcome) => events.push([kind, outcome]) });
    const send = (path: string, body: unknown) => tracked.request(path, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
    await send("/api/files/jobs/compress", { paths: ["a.md"] });
    await send("/api/files/jobs/extract", { path: "missing.zip" });
    expect(events).toEqual([["compress", "ok"], ["extract", "not_found"]]);
  });

  it("reports a batch rename's moves once it committed, and a failing listener never fails the job", async () => {
    mkdirSync(join(home, "docs"));
    for (const name of ["a.md", "b.md"]) writeFileSync(join(home, "docs", name), name);
    const moved: Array<[string, ReadonlyArray<{ from: string; to: string }>]> = [];
    const tracked = new Hono();
    registerFileJobRoutes(tracked, { homePath: home, enabled: () => true, ownerOf: () => "owner-1", onMoved: async (ownerId, moves) => { moved.push([ownerId, moves]); } });
    const send = (app: Hono, body: unknown) => app.request("/api/files/jobs/batch-rename", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
    // A swap: both moves arrive together, so tags can trade places too.
    expect((await send(tracked, { folder: "docs", renames: [{ from: "a.md", to: "b.md" }, { from: "b.md", to: "a.md" }] })).status).toBe(200);
    expect(moved).toEqual([["owner-1", [{ from: "docs/a.md", to: "docs/b.md" }, { from: "docs/b.md", to: "docs/a.md" }]]]);
    // A batch that was refused reports nothing.
    expect((await send(tracked, { folder: "docs", renames: [{ from: "missing.md", to: "c.md" }] })).status).toBe(404);
    expect(moved).toHaveLength(1);

    const failing = new Hono();
    registerFileJobRoutes(failing, { homePath: home, enabled: () => true, ownerOf: () => "owner-1", onMoved: async () => { throw new Error("database down"); } });
    expect((await send(failing, { folder: "docs", renames: [{ from: "a.md", to: "c.md" }] })).status).toBe(200);
    expect(existsSync(join(home, "docs", "c.md"))).toBe(true);
  });

  it("refuses a job inside a fenced project, as the write routes do", async () => {
    const { ProjectFenceError } = await import("../../packages/gateway/src/collaboration/project-fence.js");
    const { projectWriteAdmission } = await import("../../packages/gateway/src/files/versions-routes.js");
    const fenced = new Hono();
    registerFileJobRoutes(fenced, {
      homePath: home, enabled: () => true, ownerOf: () => "owner-1",
      admitWrite: projectWriteAdmission({ withPaths: async () => { throw new ProjectFenceError("fenced"); }, withStoredPaths: async () => { throw new ProjectFenceError("fenced"); } } as never, () => "owner-1"),
    });
    const response = await fenced.request("/api/files/jobs/compress", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ paths: ["a.md"] }) });
    expect(response.status).toBe(409);
    expect(existsSync(join(home, "a.md.zip"))).toBe(false);
  });
});
