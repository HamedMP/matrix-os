import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { createNativeProjectCheckoutStore } from "../../desktop/src/main/project-checkouts/store";

const profileId = "00000000-0000-4000-8000-000000000001";
const secondProfile = "00000000-0000-4000-8000-000000000002";
const main = { computerId: "local", authorityId: "device-main", path: "/home/owner/matrix-os", name: "matrix-os" };
const sibling = { computerId: "ssh:ci", authorityId: "core-ci", path: "/home/ci/projects/matrix-os", name: "matrix-os" };
const git = { branch: "topic", ahead: 2, behind: 0, status: "dirty" as const };
const roots: string[] = [];

async function fixture() {
  const directory = await mkdtemp(join(tmpdir(), "studio-native-project-settings-"));
  roots.push(directory);
  const open = (id = profileId) => createNativeProjectCheckoutStore({ directory, profileId: id });
  return { store: open(), open };
}

afterEach(async () => {
  await Promise.all(roots.splice(0).map((dir) => rm(dir, { recursive: true, force: true })));
});

describe("native owner Project settings", () => {
  it("only groups distinct roots by verified worktree identity on the same computer", async () => {
    const { store, open } = await fixture();
    const source = await store.register({ ...main, worktreeFamily: "git-common" });
    const worktree = await store.register({ ...main, path: "/home/owner/topic/matrix-os", worktreeFamily: "git-common" });
    const foreign = await store.register({ ...sibling, path: main.path, worktreeFamily: "git-common" });
    const replay = await open().register(main);

    expect(worktree.projectId).toBe(source.projectId);
    expect(worktree.checkoutId).not.toBe(source.checkoutId);
    expect(replay).toEqual(source);
    expect(foreign.projectId).not.toBe(source.projectId);
    expect((await open().readProject(source.projectId))?.home).toBeNull();
    expect(await open(secondProfile).readProject(source.projectId)).toBeNull();
  });

  it("confirms only the original target's receipt and persists one home on accepted open", async () => {
    const { store, open } = await fixture();
    const source = await store.register({ ...main, recipeKey: "repo-key" });
    const request = { projectId: source.projectId, computerId: sibling.computerId, clientRequestId: "req_clone", parentFolder: "/home/ci/projects", name: "matrix-os" };
    const attempt = { projectId: request.projectId, computerId: request.computerId, clientRequestId: request.clientRequestId };
    const destination = { authorityId: sibling.authorityId, bindingId: "ci-binding", path: sibling.path, recipeKey: "repo-key" };
    const [first, retry] = await Promise.all([store.reserveClone(request, destination), store.reserveClone(request, destination)]);
    expect([first.dispatch, retry.dispatch]).toEqual([true, false]);
    expect(await store.readClone(attempt, destination)).toEqual({ ...attempt, status: "pending" });
    await expect(store.readClone(attempt, { ...destination, bindingId: "reconfigured-ci" }))
      .rejects.toMatchObject({ code: "wrong_target" });
    expect((await store.readProject(source.projectId))?.checkouts).toHaveLength(1);
    await expect(store.confirmClone(attempt, { ...destination, bindingId: "reconfigured-ci" }, git))
      .rejects.toMatchObject({ code: "wrong_target" });
    await expect(store.confirmClone(attempt, { ...destination, path: main.path }, git))
      .rejects.toMatchObject({ code: "wrong_target" });
    await expect(store.reserveClone({ ...request, computerId: main.computerId }, destination))
      .rejects.toMatchObject({ code: "request_conflict" });
    const confirmed = await store.confirmClone(attempt, destination, git);
    expect(confirmed).toMatchObject({ ...attempt, status: "confirmed", checkout: { path: sibling.path, git } });
    expect(confirmed.checkout.checkoutId).not.toBe(source.checkoutId);
    expect(await open().readClone(attempt, destination)).toEqual(confirmed);
    expect((await open().readProject(source.projectId))?.checkouts).toHaveLength(2);
    expect((await store.readProject(source.projectId))?.home).toBeNull();
    await expect(store.recordOpened(source, "recycled-device")).rejects.toMatchObject({ code: "wrong_target" });

    const [winner, loser] = await Promise.all([
      store.recordOpened(confirmed.checkout, destination.authorityId),
      store.recordOpened(source, main.authorityId),
    ]);
    expect(winner).toEqual({ projectId: source.projectId, homeComputerId: sibling.computerId });
    expect(loser).toEqual(winner);
    expect((await open().readProject(source.projectId))?.home).toEqual({ computerId: sibling.computerId, authorityId: sibling.authorityId });
  });
});
