import { createHash } from "node:crypto";
import { mkdir, mkdtemp, readdir, readFile, rename, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { VIEW_UNDO_TTL_MS } from "@matrix-os/contracts/view-registry";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createViewInstaller } from "../../packages/gateway/src/views/install";
import { INSTALLED_RECORD } from "../../packages/gateway/src/views/install-store";

const source = { git: "https://github.com/acme/view" };
const { rename: realRename } = await vi.importActual<typeof import("node:fs/promises")>("node:fs/promises");
vi.mock("node:fs/promises", async (importOriginal) => {
  const fs = await importOriginal<typeof import("node:fs/promises")>();
  return { ...fs, rename: vi.fn(fs.rename) };
});

let home: string;
let installer: ReturnType<typeof createViewInstaller>;
let appDir: string;
let version: number;
let now: number;

beforeEach(async () => {
  home = await mkdtemp(join(tmpdir(), "view-install-changes-"));
  appDir = join(home, "apps", "example");
  version = 1;
  now = Date.now();
  installer = createViewInstaller({
    homePath: home,
    stagingRoot: join(home, "staging"),
    now: () => now,
    fetch: async () => {
      const dir = await mkdtemp(join(home, "clone-"));
      await writeFile(join(dir, "matrix.json"), JSON.stringify({
        name: "Example", slug: "example", version: `${version}.0.0`, runtime: "static", runtimeVersion: "^1.0.0",
        contributes: { views: [{ id: "main", title: "Main", entry: "index.html" }] },
      }));
      await mkdir(join(dir, "assets"));
      await writeFile(join(dir, "assets", "app.js"), `window.version = ${version};`);
      await writeFile(join(dir, "index.html"), `<script src="assets/app.js"></script>`);
      return { dir, sha: String(version).repeat(40), cleanup: () => rm(dir, { recursive: true, force: true }) };
    },
  });
  const first = await installer.preview(source);
  await installer.commit(first.previewId, []);
  version = 2;
});

afterEach(async () => {
  vi.mocked(rename).mockReset();
  await installer.close();
  await rm(home, { recursive: true, force: true });
});

describe("updates preserve changes to installed views", () => {
  it.each([
    { change: "an edited file", mutate: (dir: string) => writeFile(join(dir, "assets", "app.js"), "owner edit") },
    { change: "an added file", mutate: (dir: string) => writeFile(join(dir, "notes.txt"), "owner notes") },
    { change: "a removed file", mutate: (dir: string) => rm(join(dir, "assets", "app.js")) },
    { change: "an edited manifest", mutate: async (dir: string) => {
      const path = join(dir, "matrix.json");
      const manifest = JSON.parse(await readFile(path, "utf8"));
      await writeFile(path, JSON.stringify({ ...manifest, name: "Owner title" }));
    } },
    { change: "a legacy record without hashes", mutate: (dir: string) => writeFile(join(dir, INSTALLED_RECORD), JSON.stringify({
      version: 1, digest: "a".repeat(64), files: ["assets/app.js", "index.html"],
    })) },
  ])("refuses an update after detecting $change", async ({ mutate }) => {
    const preview = await installer.preview(source);
    await mutate(appDir);
    await expect(installer.commit(preview.previewId, [])).rejects.toMatchObject({ code: "conflict" });
    expect(JSON.parse(await readFile(join(appDir, "matrix.json"), "utf8")).version).toBe("1.0.0");
  });

  it("restores the installed app when a write lands between verification and the swap", async () => {
    const preview = await installer.preview(source);
    vi.mocked(rename).mockImplementation(async (from, to) => {
      if (from === appDir) await writeFile(join(appDir, "assets", "app.js"), "concurrent edit");
      await realRename(from, to);
    });
    await expect(installer.commit(preview.previewId, [])).rejects.toMatchObject({ code: "conflict" });
    expect(await readFile(join(appDir, "assets", "app.js"), "utf8")).toBe("concurrent edit");
    expect(JSON.parse(await readFile(join(appDir, "matrix.json"), "utf8")).version).toBe("1.0.0");
  });

  it("keeps a write after the second verification recoverable after expiry and restart", async () => {
    const preview = await installer.preview(source);
    let movedAside: string | undefined;
    vi.mocked(rename).mockImplementation(async (from, to) => {
      if (from === appDir) movedAside = String(to);
      if (movedAside && to === appDir) await writeFile(join(movedAside, "notes.txt"), "late edit");
      await realRename(from, to);
    });
    await installer.commit(preview.previewId, []);
    vi.mocked(rename).mockReset();
    await installer.close();
    now += VIEW_UNDO_TTL_MS + 1;
    installer = createViewInstaller({ homePath: home, stagingRoot: join(home, "staging"), now: () => now });
    await installer.ready();
    const trash = join(home, "system", "view-trash");
    const [undoRecord] = (await readdir(trash)).filter((name) => name.endsWith(".json"));
    expect(undoRecord).toBeDefined();
    expect(JSON.parse(await readFile(join(trash, undoRecord!), "utf8"))).toMatchObject({ retained: true });
    await installer.uninstall("view:example.main");
    await installer.undo(undoRecord!.slice(0, -5));
    expect(await readFile(join(appDir, "notes.txt"), "utf8")).toBe("late edit");
  });

  it("cleans up an expired update backup that still matches the installed files", async () => {
    const preview = await installer.preview(source);
    await installer.commit(preview.previewId, []);
    const trash = join(home, "system", "view-trash");
    expect(await readdir(trash)).toHaveLength(2);

    now += VIEW_UNDO_TTL_MS + 1;
    await installer.preview(source);

    expect(await readdir(trash)).toEqual([]);
    expect(await readFile(join(appDir, "assets", "app.js"), "utf8")).toBe("window.version = 2;");
  });

  it("records the hashes of shipped files and the generated manifest on every install and update", async () => {
    const hashes = async () => JSON.parse(await readFile(join(appDir, INSTALLED_RECORD), "utf8")).files;
    const expected = async () => Promise.all(["assets/app.js", "index.html", "matrix.json"].map(async (path) => ({
      path, sha256: createHash("sha256").update(await readFile(join(appDir, path))).digest("hex"),
    })));
    expect(await hashes()).toEqual(await expected());
    const preview = await installer.preview(source);
    await installer.commit(preview.previewId, []);
    expect(await hashes()).toEqual(await expected());
    expect(await readFile(join(appDir, "assets", "app.js"), "utf8")).toContain("version = 2");
  });
});
