import { spawnedNodeId } from "@matrix-os/contracts/agents-orchestration";
import { expect, it, vi } from "vitest";
import { managedLineageFixture, PARENT } from "./managed-lineage-fixture.js";

it("projects workers from the credential-bound terminal spawn into the owner node tree", async () => {
  const fixture = await managedLineageFixture();
  const { spawn, readNodes, runtime, unrelated, origin, tabs, registry } = fixture;
  try {
    expect(await readNodes()).toEqual([]);
    expect((await spawn({ workspaceId: PARENT.workspaceId, tabId: unrelated.id })).status).toBe(403);
    expect(runtime.createTab).not.toHaveBeenCalled();
    expect((await spawn(PARENT)).status).toBe(201);
    expect((await spawn(PARENT)).status).toBe(201);
    const parentId = spawnedNodeId("main", PARENT, origin.incarnation!);
    const nodes = await vi.waitFor(async () => {
      const current = await readNodes();
      expect(current).toHaveLength(3);
      return current;
    });
    expect(nodes.find(({ id }) => id === parentId)).toMatchObject({ name: "Coordinator", harness: "claude", parentNodeId: null });
    expect(nodes.filter(({ parentNodeId }) => parentNodeId === parentId).map(({ tabId }) => tabId).sort())
      .toEqual(tabs.slice(2).map(({ id }) => id).sort());
    expect(nodes.some(({ tabId }) => tabId === unrelated.id)).toBe(false);
    expect((await registry.children(PARENT)).map(({ ref }) => ref.tabId)).toEqual(tabs.slice(2).map(({ id }) => id));

    // The returned child was replaced before lineage was observed. Its replacement
    // cannot inherit the original worker's parent just because the tab ID matches.
    runtime.createTab.mockImplementationOnce(async (_id, input) => {
      const original = {
        ...origin, id: `tt_${"5".repeat(32)}`, incarnation: `ti_${"5".repeat(32)}`, name: input.name,
      };
      tabs.push({ ...original, incarnation: `ti_${"f".repeat(32)}` });
      return original;
    });
    expect((await spawn(PARENT)).status).toBe(201);
    // The following live worker must land after the rejected edge's queue entry.
    expect((await spawn(PARENT)).status).toBe(201);
    await vi.waitFor(async () => {
      const current = await readNodes();
      expect(current).toHaveLength(4);
      expect(current.some(({ tabId }) => tabId === tabs[4]?.id)).toBe(false);
      expect(current.find(({ tabId }) => tabId === tabs[5]?.id)?.parentNodeId).toBe(parentId);
    });
  } finally {
    await fixture.dispose();
  }
}, 25_000);

it("acknowledges the launched worker while advisory lineage persistence is waiting", async () => {
  const entered = Promise.withResolvers<void>();
  const release = Promise.withResolvers<void>();
  const fixture = await managedLineageFixture({ beforeProjection: () => { entered.resolve(); return release.promise; } });
  let responseStatus: number | undefined;
  let result: unknown;
  const spawn = fixture.spawn(PARENT, undefined, "Read the fixture").then(async (response) => {
    result = await response.json();
    responseStatus = response.status;
  });
  try {
    await entered.promise;
    await vi.waitFor(() => expect(responseStatus).toBe(201), { timeout: 500 });
    expect(result).toMatchObject({ firstMessage: { sent: true } });
    expect(fixture.runtime.writeInput).toHaveBeenCalledExactlyOnceWith(
      { workspaceId: PARENT.workspaceId, tabId: fixture.tabs[2]!.id }, expect.stringContaining("Read the fixture"),
      fixture.tabs[2]!.incarnation,
    );
  } finally {
    release.resolve();
    await spawn;
    await fixture.dispose();
  }
}, 25_000);

it("keeps a fast worker in its original tree when it spawns a grandchild before returning", async () => {
  const fixture = await managedLineageFixture();
  const { runtime, tabs, spawn, issueCredential, readNodes, origin, tab } = fixture;
  try {
    const worker = tab(3, "Worker");
    const workerRef = { workspaceId: worker.workspaceId, tabId: worker.id };
    runtime.createTab.mockImplementationOnce(async () => {
      tabs.push(worker);
      const credential = await issueCredential(worker);
      expect((await spawn(workerRef, credential)).status).toBe(201);
      return worker;
    });
    expect((await spawn(PARENT)).status).toBe(201);
    await vi.waitFor(async () => {
      const nodes = await readNodes();
      const parentId = spawnedNodeId("main", PARENT, origin.incarnation!);
      const workerId = spawnedNodeId("main", workerRef, worker.incarnation!);
      expect(nodes.find(({ id }) => id === workerId)).toMatchObject({ parentNodeId: parentId, depth: 1 });
      expect(nodes.find(({ tabId }) => tabId === tabs[3]?.id)).toMatchObject({ parentNodeId: workerId, depth: 2 });
    });
  } finally {
    await fixture.dispose();
  }
}, 25_000);

it("refuses a credential whose physical origin is replaced after verification", async () => {
  const verified = Promise.withResolvers<void>();
  const resume = Promise.withResolvers<void>();
  const fixture = await managedLineageFixture({ afterVerify: () => { verified.resolve(); return resume.promise; } });
  const spawning = fixture.spawn(PARENT);
  try {
    await verified.promise;
    fixture.tabs[0] = { ...fixture.origin, incarnation: `ti_${"c".repeat(32)}` };
    resume.resolve();
    expect((await spawning).status).toBe(403);
    expect(fixture.runtime.createTab).not.toHaveBeenCalled();
    expect(await fixture.readNodes()).toEqual([]);
  } finally {
    resume.resolve();
    await spawning;
    await fixture.dispose();
  }
}, 25_000);

it("fences a parent replaced while resolving the worker workspace", async () => {
  const fixture = await managedLineageFixture();
  try {
    fixture.runtime.ensureWorkspace.mockImplementationOnce(async () => {
      fixture.tabs[0] = { ...fixture.origin, incarnation: `ti_${"c".repeat(32)}` };
      return (await fixture.runtime.listWorkspaces())[0]!;
    });
    expect((await fixture.spawn(PARENT)).status).toBe(404);
    expect(fixture.runtime.createTab).not.toHaveBeenCalled();
    expect(await fixture.readNodes()).toEqual([]);
  } finally {
    await fixture.dispose();
  }
}, 25_000);
