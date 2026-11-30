// @vitest-environment jsdom
import { act, cleanup, renderHook, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { FactoryRun } from "@matrix-os/contracts/factory/client";
import type { ControlTowerClient, ListRunsQuery } from "../../../packages/ui/src/control-tower/client";
import { createFixtureControlTowerClient } from "../../../packages/ui/src/control-tower/fixture-client";
import { fixtureMessage, fixtureRun } from "../../../packages/ui/src/control-tower/fixture-data";
import { useControlTower } from "../../../packages/ui/src/control-tower/use-control-tower";
import { useThread } from "../../../packages/ui/src/control-tower/use-thread";

afterEach(cleanup);

const THREAD = "thr_paging01";

describe("useThread paging", () => {
  // Fault detected: a thread longer than one page opened at its oldest messages and never showed the newest ones.
  it("follows nextAfterSeq so the newest messages are shown", async () => {
    const client = createFixtureControlTowerClient();
    const all = Array.from({ length: 450 }, (_, index) => fixtureMessage(THREAD, index + 1, { id: `msg_paging${index + 1}`, body: `m${index + 1}` }));
    const listMessages = vi.spyOn(client, "listMessages").mockImplementation(async (_target, afterSeq = 0) => {
      const page = all.filter((message) => message.seq > afterSeq).slice(0, 200);
      return { messages: page, nextAfterSeq: page.length === 200 ? page.at(-1)!.seq : null };
    });
    const { result } = renderHook(() => useThread(client, { threadId: THREAD }));
    await waitFor(() => expect(result.current.messages.at(-1)?.seq).toBe(450));
    expect(listMessages.mock.calls.map((call) => call[1])).toEqual([undefined, 200, 400]);
    expect(result.current.messages[0]!.seq).toBe(1);
  });

  // Fault detected: a message sent while the first load was still in flight vanished when that older load landed.
  it("keeps a message sent during a slow full load", async () => {
    const client = createFixtureControlTowerClient();
    const older = fixtureMessage(THREAD, 1, { id: "msg_slowload1", body: "older" });
    const posted = fixtureMessage(THREAD, 2, { id: "msg_slowload2", body: "sent meanwhile" });
    let finishLoad: () => void = () => {};
    vi.spyOn(client, "listMessages").mockImplementation(() => new Promise((resolve) => {
      finishLoad = () => resolve({ messages: [older], nextAfterSeq: null });
    }));
    vi.spyOn(client, "postMessage").mockResolvedValue({ message: posted, duplicate: false });
    const { result } = renderHook(() => useThread(client, { threadId: THREAD }));
    await act(async () => { await result.current.send("sent meanwhile"); });
    await act(async () => { finishLoad(); });
    await waitFor(() => expect(result.current.phase).toBe("ready"));
    expect(result.current.messages.map((message) => message.body)).toEqual(["older", "sent meanwhile"]);
  });
});

describe("useThread send", () => {
  // Fault detected: posting a message moved the read cursor past a message someone else posted first, hiding it.
  it("still shows a message posted by someone else just before the user's own message", async () => {
    const client = createFixtureControlTowerClient();
    const stored = Array.from({ length: 10 }, (_, index) => fixtureMessage(THREAD, index + 1, { id: `msg_send${index + 1}` }));
    vi.spyOn(client, "listMessages").mockImplementation(async (_target, afterSeq = 0) => ({
      messages: stored.filter((message) => message.seq > afterSeq), nextAfterSeq: null,
    }));
    vi.spyOn(client, "postMessage").mockImplementation(async (_target, input) => {
      const message = fixtureMessage(THREAD, stored.length + 1, { id: `msg_send${stored.length + 1}`, body: input.body });
      stored.push(message);
      return { message } as Awaited<ReturnType<ControlTowerClient["postMessage"]>>;
    });
    const { result } = renderHook(() => useThread(client, { threadId: THREAD }));
    await waitFor(() => expect(result.current.messages.at(-1)?.seq).toBe(10));
    // Someone else posts seq 11; its change signal is still debouncing when the user sends seq 12.
    stored.push(fixtureMessage(THREAD, 11, { id: "msg_send11", body: "from someone else" }));
    client.emit({ type: "message.created", threadId: THREAD, messageId: "msg_send11", seq: 11, at: stored[10]!.createdAt });
    await act(async () => { await result.current.send("mine"); });
    await waitFor(() => expect(result.current.messages.map((message) => message.seq)).toContain(11));
    expect(result.current.messages.map((message) => message.seq).slice(-2)).toEqual([11, 12]);
  });
});

describe("useControlTower run paging", () => {
  // Fault detected: an older run waiting for review dropped off the board once 100 newer runs existed.
  it("loads every active run even when the newest page is full of finished runs", async () => {
    const client = createFixtureControlTowerClient() as ControlTowerClient;
    const finished: FactoryRun[] = Array.from({ length: 100 }, (_, index) => fixtureRun({
      id: `run_done${String(index).padStart(4, "0")}`, status: "done", finishedAt: "2026-11-29T10:00:00.000Z",
    }));
    const waiting = fixtureRun({ id: "run_waitingold1", status: "running", currentStage: "review" });
    const activePages: Record<string, { runs: FactoryRun[]; nextCursor: string | null }> = {
      first: { runs: [fixtureRun({ id: "run_active0001", status: "running", currentStage: "implement" })], nextCursor: "c1" },
      c1: { runs: [waiting], nextCursor: null },
    };
    const listRuns = vi.spyOn(client, "listRuns").mockImplementation(async (query: ListRunsQuery = {}) => {
      if (query.active === "true") return activePages[query.cursor ?? "first"]!;
      return { runs: finished, nextCursor: "older" };
    });
    const { result } = renderHook(() => useControlTower(client, null));
    await waitFor(() => expect(result.current.phase).toBe("ready"));
    const ids = result.current.data!.runs.map((run) => run.id);
    expect(ids).toContain("run_waitingold1");
    expect(ids).toContain("run_active0001");
    expect(ids).toContain("run_done0000");
    expect(new Set(ids).size).toBe(ids.length);
    expect(listRuns).toHaveBeenCalledWith(expect.objectContaining({ cursor: "c1" }));
  });
});
