import { createHash } from "node:crypto";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { createViewInstaller } from "../../packages/gateway/src/views/install";
import { INSTALLED_RECORD } from "../../packages/gateway/src/views/install-store";

const source = { git: "https://github.com/acme/view" };
let home: string;
let installer: ReturnType<typeof createViewInstaller>;
let appDir: string;
let version: number;

beforeEach(async () => {
  home = await mkdtemp(join(tmpdir(), "view-install-changes-"));
  appDir = join(home, "apps", "example");
  version = 1;
  installer = createViewInstaller({
    homePath: home,
    stagingRoot: join(home, "staging"),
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
