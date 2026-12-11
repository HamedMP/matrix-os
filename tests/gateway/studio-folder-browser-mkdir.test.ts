import { access, mkdir, mkdtemp, readFile, rename, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { CHAT_EXPECTED_TARGET_HEADER, encodeChatExpectedTargetHeader } from "@matrix-os/contracts";
import { Hono } from "hono";
import { afterEach, describe, expect, it, onTestFinished, vi } from "vitest";
import { PinnedDirectory } from "../../packages/gateway/src/app-gallery/pinned-directory.js";
import { markAuthContextReady, setPlatformVerifiedPrincipal } from "../../packages/gateway/src/request-principal.js";
import * as stateOps from "../../packages/gateway/src/state-ops.js";
import * as trashRestore from "../../packages/gateway/src/trash-restore.js";
import { createWorkspaceRoutes } from "../../packages/gateway/src/workspace-routes.js";

const target = { ownerId: "fixture-owner", machineId: "machine_project", runtimeSlot: "laptop" };
const folder = { parent: "work", name: "created", clientRequestId: "req_folder_01" };
const guarded = (changes?: Partial<typeof folder>) => ({ mode: "studio-folder-browser", folder: { ...folder, ...changes } });

async function fixture() {
  const home = await mkdtemp(join(tmpdir(), "matrix-studio-mkdir-"));
  onTestFinished(() => rm(home, { recursive: true, force: true }));
  await mkdir(join(home, "work"));
  vi.stubEnv("MATRIX_USER_ID", target.ownerId);
  vi.stubEnv("MATRIX_MACHINE_ID", target.machineId);
  vi.stubEnv("MATRIX_RUNTIME_SLOT", target.runtimeSlot);
  const app = new Hono().use("*", (context, next) => {
    markAuthContextReady(context);
    if (context.req.header("x-verified-owner") === "yes") setPlatformVerifiedPrincipal(context, target.ownerId);
    return next();
  }).route("/", createWorkspaceRoutes({
    homePath: home,
    folderRuntimeOwnerId: target.ownerId,
    getOwnerScope: () => ({ type: "user", id: target.ownerId }),
  }));
  function create(body: object = guarded(), expected: typeof target | null = target, verified = true) {
    return app.request("/api/projects/mkdir", {
      method: "POST",
      headers: {
        "content-type": "application/json",
        ...(verified ? { "x-verified-owner": "yes" } : {}),
        ...(expected ? { [CHAT_EXPECTED_TARGET_HEADER]: encodeChatExpectedTargetHeader(expected) } : {}),
      },
      body: JSON.stringify(body),
    });
  }
  return { home, create };
}

afterEach(() => { vi.unstubAllEnvs(); vi.restoreAllMocks(); });

describe("hosted Studio browser mkdir", () => {
  it("requires interactive exact authority and creates only one child on retry", async () => {
    const { home, create } = await fixture();
    expect((await create(guarded(), null)).status).toBe(400);
    expect((await create(guarded(), target, false)).status).toBe(403);
    expect((await create(guarded(), { ...target, machineId: "machine_replaced" })).status).toBe(409);
    expect((await create(guarded(), { ...target, runtimeSlot: "primary" })).status).toBe(409);
    await expect(access(join(home, "work", "created"))).rejects.toMatchObject({ code: "ENOENT" });

    const replies = await Promise.all([create(), create()]);
    expect(replies.map((reply) => reply.status).sort()).toEqual([200, 201]);
    expect(await Promise.all(replies.map((reply) => reply.json()))).toEqual([{ path: "work/created" }, { path: "work/created" }]);
    expect((await create(guarded({ name: "replacement" }))).status).toBe(409);
    expect((await create(guarded({ clientRequestId: "req_folder_02" }))).status).toBe(409);

    await rename(join(home, "work", "created"), join(home, "work", "previous"));
    await mkdir(join(home, "work", "created"));
    await writeFile(join(home, "work", "created", "owner-file"), "owner data");
    expect((await create()).status).toBe(409);
    expect(await readFile(join(home, "work", "created", "owner-file"), "utf8")).toBe("owner data");
  });

  it("refuses root, protected paths and aliases and keeps old default creation usable", async () => {
    const { home, create } = await fixture();
    await mkdir(join(home, ".ssh"));
    await symlink(join(home, "work"), join(home, "alias"), "dir");
    for (const parent of ["", "projects", ".ssh", "alias", "work/../work"]) {
      expect((await create(guarded({ parent }))).ok).toBe(false);
    }
    expect((await create({ mode: "studio-folder-browser", ...folder }, null)).status).toBe(400);
    await expect(access(join(home, "projects"))).rejects.toMatchObject({ code: "ENOENT" });
    const legacy = await create({ name: "legacy" }, null);
    expect(legacy.status).toBe(201);
    expect(await legacy.json()).toEqual({ path: "projects/legacy" });
  });

  it("does not write into a replacement parent and reports a changed target", async () => {
    const { home, create } = await fixture();
    const original = PinnedDirectory.prototype.createChild;
    vi.spyOn(PinnedDirectory.prototype, "createChild").mockImplementationOnce(async function (this: PinnedDirectory, ...args) {
      await rename(join(home, "work"), join(home, "previous"));
      await mkdir(join(home, "work"));
      await writeFile(join(home, "work", "owner-file"), "owner data");
      return original.call(this, ...args);
    });
    const reply = await create();
    expect(reply.status).toBe(409);
    expect(await reply.json()).toMatchObject({ error: { code: "target_changed" } });
    await expect(access(join(home, "work", "created"))).rejects.toMatchObject({ code: "ENOENT" });
    expect(await readFile(join(home, "work", "owner-file"), "utf8")).toBe("owner data");
  });

  it("rejects a replaced child before acknowledging a durable create", async () => {
    const { home, create } = await fixture();
    const publish = stateOps.atomicCreateJson;
    vi.spyOn(stateOps, "atomicCreateJson").mockImplementationOnce(async (...args) => {
      const written = await publish(...args);
      await rename(join(home, "work", "created"), join(home, "work", "previous"));
      await mkdir(join(home, "work", "created"));
      await writeFile(join(home, "work", "created", "owner-file"), "owner data");
      return written;
    });
    expect(await (await create()).json()).toMatchObject({ error: { code: "target_changed" } });
    expect((await create()).status).toBe(409);
    expect(await readFile(join(home, "work", "created", "owner-file"), "utf8")).toBe("owner data");
  });

  it("does not adopt a public child replaced before the first identity read", async () => {
    const { home, create } = await fixture();
    const published = Promise.withResolvers<void>();
    const replacementComplete = Promise.withResolvers<void>();
    async function holdBeforeRead() {
      published.resolve();
      await replacementComplete.promise;
    }
    const openChild = PinnedDirectory.prototype.child;
    vi.spyOn(PinnedDirectory.prototype, "child").mockImplementation(async function (this: PinnedDirectory, name) {
      if (name === "created") await holdBeforeRead();
      return openChild.call(this, name);
    });
    const publish = trashRestore.restoreWithoutReplacing;
    vi.spyOn(trashRestore, "restoreWithoutReplacing").mockImplementation(async (...args) => {
      const moved = await publish(...args);
      if (moved && args[2] === "created") await holdBeforeRead();
      return moved;
    });

    const pending = create();
    await published.promise;
    try {
      await rename(join(home, "work", "created"), join(home, "work", "previous"));
      await mkdir(join(home, "work", "created"));
      await writeFile(join(home, "work", "created", "owner-file"), "owner data");
    } finally { replacementComplete.resolve(); }
    const refused = await pending;
    expect(refused.status).toBe(409);
    expect(await refused.json()).toMatchObject({ error: { code: "target_changed" } });
    expect((await create()).status).toBe(409);
    expect(await readFile(join(home, "work", "created", "owner-file"), "utf8")).toBe("owner data");
  });
});
