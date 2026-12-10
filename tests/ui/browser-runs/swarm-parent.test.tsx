// @vitest-environment jsdom
import { act, cleanup, renderHook, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { BrowserRun } from "@matrix-os/contracts/browser-runs";
import {
  bindBrowserRunsClient, createBrowserRunsFixtureClient, useBrowserRunsCount,
} from "../../../packages/ui/src/browser-runs/index.js";

const client = createBrowserRunsFixtureClient({ now: () => new Date("2026-12-09T10:00:00.000Z") });
const parent = { computerId: "computer:primary", nodeId: "child-a", parentNodeId: "parent-a" };
let unbind: (() => void) | undefined;

afterEach(() => {
  cleanup();
  unbind?.();
  vi.useRealTimers();
});

async function loadRuns() {
  const { runs } = await client.list({ limit: 100 });
  const chat = runs.find((run) => run.state === "browsing")!;
  const child: BrowserRun = {
    ...chat,
    runId: "run-child-a",
    computerId: parent.computerId,
    actor: { kind: "swarm_child", nodeId: parent.nodeId, parentNodeId: parent.parentNodeId },
  };
  return { chat, child };
}

describe("Agents Running browser inventory parent", () => {
  it("reports a single scoped parent across pages alongside active chats and historical children", async () => {
    const { chat, child } = await loadRuns();
    const sibling: BrowserRun = {
      ...child, runId: "run-child-b", state: "queued",
      actor: { kind: "swarm_child", nodeId: "child-b", parentNodeId: parent.parentNodeId },
    };
    const historical: BrowserRun = {
      ...child, runId: "old-child", state: "done",
      actor: { kind: "swarm_child", nodeId: "old-child", parentNodeId: "old-parent" },
    };
    const list = vi.fn<typeof client.list>(async ({ cursor }) => cursor
      ? { runs: [child, sibling], nextCursor: null }
      : { runs: [chat, historical], nextCursor: "p2" });
    unbind = bindBrowserRunsClient({ ...client, list });

    const { result } = renderHook(() => useBrowserRunsCount({ computerId: "primary", refreshMs: 0 }));
    await waitFor(() => expect(result.current.ready).toBe(true));
    expect(list).toHaveBeenLastCalledWith({ computerId: parent.computerId, cursor: "p2", limit: 100 }, expect.anything());
    expect(result.current).toMatchObject({ active: 3, swarmParent: parent });
  });

  it.each([
    { computerId: parent.computerId, parentNodeId: "parent-b", nextCursor: null },
    { computerId: "computer:secondary", parentNodeId: parent.parentNodeId, nextCursor: null },
    { computerId: parent.computerId, parentNodeId: parent.parentNodeId, nextCursor: "p2" },
  ])("omits the parent with competing lineage or an incomplete inventory (%j)", async ({ computerId, parentNodeId, nextCursor }) => {
    const { child } = await loadRuns();
    const other: BrowserRun = {
      ...child, runId: "run-child-b", computerId,
      actor: { kind: "swarm_child", nodeId: "child-b", parentNodeId },
    };
    const list = vi.fn<typeof client.list>(async ({ cursor }) => cursor
      ? { runs: [other], nextCursor }
      : { runs: [child], nextCursor: "p2" });
    unbind = bindBrowserRunsClient({ ...client, list });

    const { result } = renderHook(() => useBrowserRunsCount(0));
    await waitFor(() => expect(result.current.total).toBe(2));
    expect(result.current.truncated).toBe(Boolean(nextCursor));
    expect(result.current.swarmParent).toBeUndefined();
  });

  it("clears the caption on a failed refresh or a scope change and restores it after recovery", async () => {
    const { chat, child } = await loadRuns();
    vi.useFakeTimers();
    let finishRefresh: ((value: Awaited<ReturnType<typeof client.list>>) => void) | undefined;
    const list = vi.fn<typeof client.list>()
      .mockResolvedValueOnce({ runs: [child], nextCursor: null })
      .mockImplementationOnce(() => new Promise((resolve) => { finishRefresh = resolve; }))
      .mockRejectedValueOnce(new Error("Offline"))
      .mockResolvedValueOnce({ runs: [child], nextCursor: null })
      .mockResolvedValue({ runs: [chat], nextCursor: null });
    unbind = bindBrowserRunsClient({ ...client, list });

    const { result, rerender } = renderHook(
      ({ computerId }) => useBrowserRunsCount({ computerId, refreshMs: 100 }),
      { initialProps: { computerId: "primary" } },
    );
    await act(async () => {});
    expect(result.current.swarmParent).toEqual(parent);

    await act(async () => { await vi.advanceTimersByTimeAsync(100); });
    expect(result.current.swarmParent).toEqual(parent);
    await act(async () => { finishRefresh?.({ runs: [child], nextCursor: null }); });

    await act(async () => { await vi.advanceTimersByTimeAsync(100); });
    expect(result.current.swarmParent).toBeUndefined();
    expect(result.current.active).toBe(1);

    await act(async () => { await vi.advanceTimersByTimeAsync(200); });
    expect(result.current.swarmParent).toEqual(parent);

    rerender({ computerId: "all" });
    expect(result.current.swarmParent).toBeUndefined();
    await act(async () => {});
    expect(result.current).toMatchObject({ ready: true, active: 1 });
    expect(result.current.swarmParent).toBeUndefined();
  });
});
