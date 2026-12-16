// Spec 2797 → Mirror on disk; Rollout → Owner data. Faults caught: Postgres
// rolling back because the mirror failed, a failed mirror write never being
// retried, a restore importing twice or over existing rows, and host-bundle
// or template updates overwriting the owner's home/shell.
import { mkdtemp, readFile, rm, writeFile, mkdir, chmod } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { readFileSync } from "node:fs";
import { createHash } from "node:crypto";
import { spawnSync } from "node:child_process";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { KyselyPGlite } from "kysely-pglite";
import { BlackboardRepository } from "../../../packages/gateway/src/blackboard/repository.js";
import { BlackboardMirror } from "../../../packages/gateway/src/blackboard/mirror.js";
import { BlackboardService } from "../../../packages/gateway/src/blackboard/service.js";
import { BlackboardSubscriptionHub } from "../../../packages/gateway/src/blackboard/subscriptions.js";
import { createBlockCatalog } from "../../../packages/gateway/src/blackboard/validate.js";
import { moneyView } from "../fixtures/money-view.js";

const OWNER = "user_a";

function spec() {
  const { id: _id, ...rest } = moneyView();
  return rest;
}

describe("home/shell mirror", () => {
  let home: string;
  let pglite: InstanceType<typeof KyselyPGlite>;
  let repository: BlackboardRepository;
  let mirror: BlackboardMirror;

  beforeEach(async () => {
    home = await mkdtemp(join(tmpdir(), "blackboard-home-"));
    pglite = await KyselyPGlite.create();
    repository = new BlackboardRepository(pglite.dialect);
    await repository.bootstrap();
    mirror = new BlackboardMirror({ homePath: home, repository, log: { warn: vi.fn() } });
  });

  afterEach(async () => {
    await repository.destroy();
    await chmod(join(home, "shell"), 0o755).catch((error: unknown) => {
      if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
    });
    await rm(home, { recursive: true, force: true });
  });

  it("writes the space and each view after a commit", async () => {
    const { id } = await repository.createView(OWNER, { kind: "app", name: "Money", spec: spec(), createdBy: "owner" });
    await mirror.sync(OWNER);
    const space = JSON.parse(await readFile(join(home, "shell/space.json"), "utf8"));
    expect(space.views).toEqual([id]);
    const view = JSON.parse(await readFile(join(home, `shell/views/${id}.json`), "utf8"));
    expect(view.name).toBe("Money");
  });

  it("keeps Postgres committed when the mirror fails, and retries on the next commit", async () => {
    await mkdir(join(home, "shell"), { recursive: true });
    await chmod(join(home, "shell"), 0o500);
    const { id } = await repository.createView(OWNER, { kind: "app", name: "Money", spec: spec(), createdBy: "owner" });
    expect(await mirror.sync(OWNER)).toBe(false);
    expect((await repository.getView(OWNER, id)).view.name).toBe("Money");
    expect(mirror.pending()).toBe(true);
    await chmod(join(home, "shell"), 0o755);
    expect(await mirror.sync(OWNER)).toBe(true);
    expect(mirror.pending()).toBe(false);
    expect(JSON.parse(await readFile(join(home, `shell/views/${id}.json`), "utf8")).name).toBe("Money");
  });

  it("mirrors only the machine owner's space, never a collaborator's", async () => {
    const service = new BlackboardService({ repository, catalog: createBlockCatalog(), hub: new BlackboardSubscriptionHub(), mirror, mirrorOwnerId: OWNER, log: { warn: vi.fn() } });
    const sync = vi.spyOn(mirror, "sync");
    await service.createView("user_collaborator", { kind: "app", name: "Theirs", spec: spec(), author: "owner" });
    expect(sync).not.toHaveBeenCalled();
    await service.createView(OWNER, { kind: "app", name: "Mine", spec: spec(), author: "owner" });
    expect(sync).toHaveBeenCalledWith(OWNER);
  });

  it("removes a deleted view's file", async () => {
    const keep = await repository.createView(OWNER, { kind: "app", name: "Home", spec: spec(), createdBy: "owner" });
    const { id } = await repository.createView(OWNER, { kind: "app", name: "Money", spec: spec(), createdBy: "owner" });
    await mirror.sync(OWNER);
    await repository.deleteView(OWNER, id, { baseRevision: 1 });
    await mirror.sync(OWNER);
    await expect(readFile(join(home, `shell/views/${id}.json`), "utf8")).rejects.toMatchObject({ code: "ENOENT" });
    expect(JSON.parse(await readFile(join(home, `shell/views/${keep.id}.json`), "utf8")).name).toBe("Home");
  });

  it("imports a mirror once when Postgres is empty, as after a restore or a move", async () => {
    const { id } = await repository.createView(OWNER, { kind: "app", name: "Money", spec: spec(), createdBy: "owner" });
    await mirror.sync(OWNER);
    const fresh = new BlackboardRepository((await KyselyPGlite.create()).dialect);
    await fresh.bootstrap();
    const freshMirror = new BlackboardMirror({ homePath: home, repository: fresh, log: { warn: vi.fn() } });
    expect(await freshMirror.importIfEmpty(OWNER)).toBe(1);
    expect((await fresh.getView(OWNER, id)).view.name).toBe("Money");
    expect(await freshMirror.importIfEmpty(OWNER)).toBe(0);
    await fresh.destroy();
  });

  it("skips mirror files whose names or contents are not valid views", async () => {
    await mkdir(join(home, "shell/views"), { recursive: true });
    await writeFile(join(home, "shell/space.json"), JSON.stringify({ home: null, views: ["view_01JF9M4TAAAAAAAAAAAAAAAAAA"], theme: { preset: "night" }, composer: { rest: "bottom", voice: "tap", model: "auto" } }));
    await writeFile(join(home, "shell/views/view_01JF9M4TAAAAAAAAAAAAAAAAAA.json"), JSON.stringify({ name: 3 }));
    expect(await mirror.importIfEmpty(OWNER)).toBe(0);
  });

  it("is never overwritten by a template sync, even if a template ships shell files", async () => {
    const work = await mkdtemp(join(tmpdir(), "blackboard-template-sync-"));
    const appDir = join(work, "app");
    const homeDir = join(work, "home");
    try {
      await mkdir(join(appDir, "home", "shell"), { recursive: true });
      await mkdir(join(homeDir, "shell"), { recursive: true });
      const sha = (text: string) => createHash("sha256").update(text).digest("hex");
      // The home file matches what an older template recorded, so an unprotected sync would "upgrade" it.
      await writeFile(join(appDir, "home", ".template-manifest.json"), JSON.stringify({ "shell/space.json": sha("template v2") }));
      await writeFile(join(appDir, "home", "shell", "space.json"), "template v2");
      await writeFile(join(homeDir, ".template-manifest.json"), JSON.stringify({ "shell/space.json": sha("owner space") }));
      await writeFile(join(homeDir, "shell", "space.json"), "owner space");
      const result = spawnSync("bash", [join(process.cwd(), "distro/customer-vps/host-bin/matrix-sync-bundled-home-assets")], {
        cwd: process.cwd(),
        encoding: "utf8",
        env: { ...process.env, APP_DIR: appDir, MATRIX_HOME: homeDir },
      });
      expect(result.status, result.stderr || result.stdout).toBe(0);
      expect(await readFile(join(homeDir, "shell", "space.json"), "utf8")).toBe("owner space");
    } finally {
      await rm(work, { recursive: true, force: true });
    }
  });

  it("is in the host bundle's protected paths", () => {
    expect(readFileSync("scripts/host-bundle-incremental-manifest.mjs", "utf8")).toContain('"/home/matrix/home/shell/"');
  });
});
