import { execFile } from "node:child_process";
import { cp, lstat, mkdir, mkdtemp, readdir, readFile, rename, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";
import { afterEach, describe, expect, it, vi } from "vitest";
import { createLocalCheckoutBinding } from "../../desktop/src/main/project-checkouts/local-binding";
import { createNativeProjectCheckoutPort } from "../../desktop/src/main/project-checkouts/port";
import { createNativeProjectCheckoutStore } from "../../desktop/src/main/project-checkouts/store";

const interrupted = vi.hoisted(() => ({ path: null as string | null, reached: false }));
vi.mock("node:fs/promises", async (load) => {
  const actual = await load<typeof import("node:fs/promises")>();
  return {
    ...actual,
    async rename(from: Parameters<typeof actual.rename>[0], to: Parameters<typeof actual.rename>[1]) {
      if (interrupted.path && to === interrupted.path) {
        interrupted.reached = true;
        throw new Error("fixture process ended before checkout publication");
      }
      return actual.rename(from, to);
    },
    async rmdir(path: Parameters<typeof actual.rmdir>[0]) {
      if (interrupted.path && path === interrupted.path) throw new Error("fixture bypasses stopped process cleanup");
      return actual.rmdir(path);
    },
  };
});

const exec = promisify(execFile);
const roots: string[] = [];

async function fixture(retiredExecutor?: string) {
  const root = await mkdtemp(join(tmpdir(), "studio-local-project-clone-"));
  roots.push(root);
  const home = join(root, "home");
  const source = join(home, "source");
  const parentFolder = join(home, "projects");
  const profileId = "00000000-0000-4000-8000-000000000001";
  await Promise.all([mkdir(source, { recursive: true }), mkdir(parentFolder, { recursive: true })]);
  const git = async (directory: string, ...args: string[]) => exec("git", [
    "-c", "user.name=Checkout fixture", "-c", "user.email=checkout@example.test", ...args,
  ], { cwd: directory, env: { ...process.env, GIT_CONFIG_GLOBAL: "/dev/null", GIT_CONFIG_NOSYSTEM: "1" } });
  await git(source, "init", "-b", "main");
  await writeFile(join(source, "proof.txt"), "reviewed checkout fixture");
  await git(source, "add", "proof.txt");
  await git(source, "commit", "-m", "fixture");
  await git(source, "remote", "add", "origin", "https://github.com/owner/source.git");
  const transfer = vi.fn(async ({ destination }: { destination: string }) => {
    await git(home, "clone", "--", source, destination);
    await git(destination, "remote", "set-url", "origin", "https://github.com/owner/source.git");
  });
  const target = createLocalCheckoutBinding({ home, profileId, transfer });
  const openStore = () => createNativeProjectCheckoutStore({ directory: join(root, "settings"), profileId });
  const makePort = (store = openStore(), binding = target) => createNativeProjectCheckoutPort({
    store,
    bind: async (computerId) => computerId === "local" ? binding : null,
    inventory: async () => [{ computerId: "local", status: "ready" }],
  });
  const store = openStore();
  const port = makePort(store, retiredExecutor && target.clone ? { ...target, clone: { ...target.clone, executorId: retiredExecutor } } : target);
  const opened = await port.resolveProjectCheckout({ computerId: "local", path: source });
  return { port, opened, transfer, parentFolder, store, makePort, target };
}

afterEach(async () => {
  interrupted.path = null;
  interrupted.reached = false;
  await Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true })));
});

describe("This computer Clone here", () => {
  it("uses the saved recipe and actual checked-out files before adding the confirmed path", async () => {
    const { port, opened, transfer, parentFolder } = await fixture();
    const request = { projectId: opened.projectId, computerId: "local", clientRequestId: "req_clone", parentFolder, name: "source" };
    const { projectId, computerId, clientRequestId } = request;
    const attempt = { projectId, computerId, clientRequestId };
    expect(await port.cloneHere(request)).toEqual({ ...attempt, status: "pending" });
    const path = join(parentFolder, request.name);
    await vi.waitFor(async () => expect(await port.getCloneHere(attempt)).toMatchObject({
      ...attempt, status: "confirmed", checkout: { path, git: { branch: "main", status: "clean" } },
    }));
    expect(await readFile(join(path, "proof.txt"), "utf8")).toBe("reviewed checkout fixture");
    expect(transfer).toHaveBeenCalledTimes(1);
    expect(transfer.mock.calls[0]?.[0]).toMatchObject({ recipe: { repository: "owner/source", protocol: "https" } });
    const replay = await port.cloneHere(request);
    expect(replay.status).toBe("confirmed");
    expect(transfer).toHaveBeenCalledTimes(1);
    expect((await port.readProject(projectId)).homeComputerId).toBeNull();
  });

  it("keeps an existing destination intact and records a bounded failure without cloning", async () => {
    const { port, opened, transfer, parentFolder } = await fixture();
    const request = { projectId: opened.projectId, computerId: "local", clientRequestId: "req_conflict", parentFolder, name: "source" };
    const { projectId, computerId, clientRequestId } = request;
    const path = join(parentFolder, request.name);
    await mkdir(path);
    await writeFile(join(path, "keep.txt"), "owner data");
    await port.cloneHere(request);
    await vi.waitFor(async () => expect(await port.getCloneHere({ projectId, computerId, clientRequestId }))
      .toMatchObject({ status: "failed", code: "folder_conflict" }));
    expect(transfer).not.toHaveBeenCalled();
    expect(await readFile(join(path, "keep.txt"), "utf8")).toBe("owner data");
    expect((await port.readProject(projectId)).checkouts).toHaveLength(1);
  });

  it("reconciles an exact checkout after filesystem commit and before the owner receipt was written", async () => {
    const { port, opened, transfer, parentFolder, store, makePort } = await fixture();
    const attempt = { projectId: opened.projectId, computerId: "local", clientRequestId: "req_lost_receipt" };
    const input = { ...attempt, parentFolder, name: "source" };
    const confirm = vi.spyOn(store, "confirmClone").mockRejectedValueOnce(new Error("fixture lost settings write"));
    expect(await port.cloneHere(input)).toMatchObject({ status: "pending" });
    await vi.waitFor(() => expect(confirm).toHaveBeenCalledTimes(1));
    const path = join(parentFolder, input.name);
    expect(await readFile(join(path, "proof.txt"), "utf8")).toBe("reviewed checkout fixture");

    const restarted = makePort();
    expect(await restarted.getCloneHere(attempt)).toMatchObject({ ...attempt, status: "confirmed", checkout: { path } });
    expect(await restarted.cloneHere(input)).toMatchObject({ status: "confirmed" });
    expect((await restarted.readProject(attempt.projectId)).checkouts).toHaveLength(2);
    expect(transfer).toHaveBeenCalledTimes(1);
  });

  it.each(["checkout", "Git metadata"])("does not confirm replaced %s containing the same repo after clone publication", async (replace) => {
    const { port, opened, target, parentFolder, store } = await fixture();
    const attempt = { projectId: opened.projectId, computerId: "local", clientRequestId: "req_replaced_clone" };
    const path = join(parentFolder, "source");
    const inspect = target.inspect;
    vi.spyOn(target, "inspect").mockImplementationOnce(async (requested, signal) => {
      expect(requested).toBe(path);
      const selected = replace === "checkout" ? path : join(path, ".git");
      const previous = `${selected}-old`;
      await rename(selected, previous);
      await cp(previous, selected, { recursive: true });
      return inspect(requested, signal);
    });
    expect(await port.cloneHere({ ...attempt, parentFolder, name: "source" })).toMatchObject({ status: "pending" });
    await vi.waitFor(async () => expect(await store.readClone(attempt, target)).toMatchObject({ status: "failed", code: "wrong_target" }));
    expect((await port.readProject(opened.projectId)).checkouts).toHaveLength(1);
  });

  it("settles an interrupted earlier process when its exact destination was never published", async () => {
    const { port, opened, parentFolder, store, makePort, target, transfer } = await fixture();
    const attempt = { projectId: opened.projectId, computerId: "local", clientRequestId: "req_prepublication_loss" };
    const input = { ...attempt, parentFolder, name: "source" };
    const path = join(parentFolder, input.name);
    await store.reserveClone(input, {
      authorityId: target.authorityId, bindingId: target.bindingId, path, recipeKey: "https:owner/source",
    }, "a-stopped-main-process");

    expect(await makePort().getCloneHere(attempt)).toEqual({ ...attempt, status: "failed", code: "clone_failed" });
    expect((await port.readProject(opened.projectId)).checkouts).toHaveLength(1);
    await expect(lstat(path)).rejects.toMatchObject({ code: "ENOENT" });
    expect(transfer).not.toHaveBeenCalled();
  });

  it("settles a restarted clone after the actual reservation without deleting the unproven directory", async () => {
    const { port, opened, transfer, parentFolder, store, makePort, target } = await fixture("stopped-after-reservation");
    const attempt = { projectId: opened.projectId, computerId: "local", clientRequestId: "req_lost_rename" };
    const input = { ...attempt, parentFolder, name: "source" };
    const path = join(parentFolder, input.name);
    interrupted.path = path;
    expect(await port.cloneHere(input)).toMatchObject({ status: "pending" });
    await vi.waitFor(() => expect(interrupted.reached).toBe(true));
    expect(await readdir(path)).toEqual([]);
    expect(await store.readClone(attempt, target)).toEqual({ ...attempt, status: "pending" });

    const restarted = makePort();
    expect(await restarted.getCloneHere(attempt)).toEqual({ ...attempt, status: "failed", code: "folder_conflict" });
    expect(await restarted.cloneHere(input)).toMatchObject({ status: "failed", code: "folder_conflict" });
    expect(await readdir(path)).toEqual([]);
    expect((await restarted.readProject(opened.projectId)).checkouts).toHaveLength(1);
    expect(transfer).toHaveBeenCalledTimes(1);
  });
});
