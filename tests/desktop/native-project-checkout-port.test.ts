import { execFile } from "node:child_process";
import { mkdtemp, mkdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";
import { afterEach, describe, expect, it, vi } from "vitest";
import { createNativeProjectCheckoutPort, type NativeCheckoutBinding } from "../../desktop/src/main/project-checkouts/port";
import { readNativeCheckoutGit } from "../../desktop/src/main/project-checkouts/read-git";
import { createNativeProjectCheckoutStore } from "../../desktop/src/main/project-checkouts/store";

const exec = promisify(execFile);
const roots: string[] = [];

async function fixture() {
  const root = await mkdtemp(join(tmpdir(), "studio-native-project-port-"));
  roots.push(root);
  const mainPath = join(root, "first", "matrix-os");
  const otherPath = join(root, "second", "matrix-os");
  const command = async (directory: string, args: string[]) => exec("git", [
    "-c", "user.name=Checkout fixture", "-c", "user.email=checkout@example.test", ...args,
  ], { cwd: directory, env: { ...process.env, GIT_CONFIG_GLOBAL: "/dev/null", GIT_CONFIG_NOSYSTEM: "1" } });
  for (const [path, branch] of [[mainPath, "topic"], [otherPath, "main"]]) {
    await mkdir(path!, { recursive: true });
    await command(path!, ["init", "-b", branch!]);
    await command(path!, ["commit", "--allow-empty", "-m", "fixture"]);
  }
  await writeFile(join(mainPath, "untracked.txt"), "fixture");
  const store = createNativeProjectCheckoutStore({ directory: root, profileId: "00000000-0000-4000-8000-000000000001" });
  const release = Promise.withResolvers<void>();
  const observed = async (path: string) => ({ path, name: "matrix-os", git: await readNativeCheckoutGit(path), recipeKey: "repo-key" });
  const local: NativeCheckoutBinding = {
    computerId: "local", authorityId: "device", bindingId: "local-session",
    inspect: vi.fn(async () => observed(mainPath)),
  };
  const ci: NativeCheckoutBinding = {
    computerId: "ssh:ci", authorityId: "core-ci", bindingId: "saved-connection",
    inspect: vi.fn(async () => observed(otherPath)),
    clone: {
      defaults: async () => ({ parentFolder: join(root, "second"), name: "matrix-os", recipeLabel: "owner/matrix-os" }),
      destination: async () => otherPath,
      run: vi.fn(async ({ attempt }) => {
        await release.promise;
        return { ...attempt, authorityId: ci.authorityId, bindingId: ci.bindingId, path: otherPath };
      }),
    },
  };
  let connection = ci;
  const port = createNativeProjectCheckoutPort({
    store,
    inventory: async () => [{ computerId: "local", status: "ready" }, { computerId: "ssh:ci", status: "ready" }],
    bind: async (computerId) => computerId === "local" ? local : computerId === "ssh:ci" ? connection : null,
  });
  return { port, store, mainPath, otherPath, release, root, local, ci, replaceCi: () => { connection = { ...ci, bindingId: "new-connection" }; } };
}

afterEach(async () => {
  await Promise.all(roots.splice(0).map((dir) => rm(dir, { recursive: true, force: true })));
});

describe("native Project checkout producer", () => {
  it("uses the first explicit open and adds only a correlated checkout on the chosen computer", async () => {
    const { port, mainPath, otherPath, release, root, ci } = await fixture();
    const source = await port.resolveProjectCheckout({ computerId: "local", path: mainPath });
    expect(await port.readProject(source.projectId)).toMatchObject({
      homeComputerId: null,
      checkouts: [{ checkoutId: source.checkoutId, path: mainPath, git: { branch: "topic", status: "dirty" } }],
    });
    expect(await port.recordCheckoutOpened({
      projectId: source.projectId, checkoutId: source.checkoutId, computerId: source.computerId,
    })).toEqual({ projectId: source.projectId, homeComputerId: "local" });
    const attempt = { projectId: source.projectId, computerId: "ssh:ci", clientRequestId: "req_clone" };
    const input = { ...attempt, parentFolder: join(root, "second"), name: "matrix-os" };
    const [started, retried] = await Promise.all([port.cloneHere(input), port.cloneHere(input)]);
    try {
      expect(started).toEqual({ ...attempt, status: "pending" });
      expect(retried).toEqual(started);
      expect(await port.getCloneHere(attempt)).toEqual(started);
      expect((await port.readProject(source.projectId)).checkouts).toHaveLength(1);
    } finally {
      release.resolve();
    }
    await vi.waitFor(async () => expect(await port.getCloneHere(attempt)).toMatchObject({
      ...attempt, status: "confirmed", checkout: { path: otherPath, git: { branch: "main", status: "clean" } },
    }));
    const project = await port.readProject(source.projectId);
    expect(project.homeComputerId).toBe("local");
    expect(project.checkouts).toMatchObject([
      { checkoutId: source.checkoutId, computerId: "local", path: mainPath, git: { branch: "topic", status: "dirty" } },
      { computerId: "ssh:ci", path: otherPath, git: { branch: "main", status: "clean" } },
    ]);
    expect(project.checkouts[1]?.checkoutId).not.toBe(source.checkoutId);
    expect(ci.clone?.run).toHaveBeenCalledTimes(1);
  });

  it("rejects completion and readback after the same core's saved route changes", async () => {
    const { port, store, mainPath, root, release, replaceCi, ci } = await fixture();
    const source = await port.resolveProjectCheckout({ computerId: "local", path: mainPath });
    const attempt = { projectId: source.projectId, computerId: "ssh:ci", clientRequestId: "req_clone" };
    expect(await port.cloneHere({ ...attempt, parentFolder: join(root, "second"), name: "matrix-os" })).toEqual({ ...attempt, status: "pending" });
    try {
      await vi.waitFor(() => expect(ci.clone?.run).toHaveBeenCalledTimes(1));
      replaceCi();
    } finally {
      release.resolve();
    }
    await vi.waitFor(async () => expect(await store.readClone(attempt, ci)).toEqual({ ...attempt, status: "failed", code: "wrong_target" }));
    await expect(port.getCloneHere(attempt)).rejects.toMatchObject({ code: "wrong_target" });
    expect((await port.readProject(source.projectId)).checkouts).toHaveLength(1);
  });
});
