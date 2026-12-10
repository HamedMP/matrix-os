import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { createTerminalLiveOwnership } from "../../../packages/gateway/src/terminal-live-ownership.js";
import { createTerminalTabSession } from "../../../packages/gateway/src/terminal/tab-session.js";

const cleanup: Array<() => Promise<void>> = [];
afterEach(async () => { vi.useRealTimers(); for (const close of cleanup.splice(0)) await close(); });

const OWNER = "user_owner";
const REF = { workspaceId: `tws_${"a".repeat(32)}`, tabId: `tt_${"b".repeat(32)}` };

async function fixture(
  withWorkspace: (run: () => Promise<unknown>) => Promise<unknown>,
  confirmLease = async () => true,
  client: "app" | "browser" = "app",
) {
  const homePath = await mkdtemp(join(tmpdir(), "app-os-lease-"));
  const ownership = createTerminalLiveOwnership();
  cleanup.push(async () => { ownership.close(); await rm(homePath, { recursive: true, force: true }); });
  const key = `${OWNER}:${REF.workspaceId}:${REF.tabId}`;
  const onRevoked = vi.fn();
  ownership.attach({ key, viewerId: "person-typing", exclusive: true, onRevoked });
  const listed = Promise.withResolvers<unknown>();
  const stream = { send: vi.fn(), close: vi.fn() };
  const attach = vi.fn((_input: { onFrame(frame: unknown): void; onClose(): void; onError(error: Error): void }) => stream);
  const detach = vi.spyOn(ownership, "detach");
  const sink = { send: vi.fn(), close: vi.fn() };
  const session = createTerminalTabSession({
    homePath,
    terminalWorkspaceRuntime: { listWorkspaces: () => listed.promise, attach } as never,
    terminalLiveOwnership: ownership,
    workspaceSessionRuntimeBridge: { consumeSessionAttachment: vi.fn() } as never,
    terminalRuntimeOwnerIds: [OWNER],
    chatRepository: null,
    terminalWorkspaceProjectAdmission: {
      withWorkspace: (_owner: string, _workspace: string, _action: string, run: () => Promise<unknown>) => withWorkspace(run),
    } as never,
    telemetry: { attachRequest: vi.fn(), inputOverflow: vi.fn(), runtimeError: vi.fn(), close: vi.fn() },
    logBestEffortFailure: vi.fn(),
    logUnexpectedWsSendFailure: vi.fn(),
  }, {
    principal: { userId: OWNER, source: "jwt" }, terminalRef: REF, client, lease: "exclusive", confirmLease,
    cols: 80, rows: 24, fromSeq: 0, binaryInput: false, nativeScroll: false,
  }, sink);
  return {
    session, attach, sink, onRevoked, stream, detach,
    /** Ownership starts with the person, so this is everything the app did to it. */
    joined: vi.spyOn(ownership, "attach"),
    runtime: async () => {
      await vi.waitFor(() => expect(attach).toHaveBeenCalled());
      const { onFrame, onClose, onError } = attach.mock.calls[0]![0];
      return { onClose, onError, emit: (type: string, extra: object = {}) => onFrame({ type, terminalRef: REF, revision: 1, ...extra }) };
    },
    list: () => listed.resolve([{ id: REF.workspaceId, tabs: [{ id: REF.tabId, accessScope: "owner" }] }]),
    writer: () => ownership.role(key, "person-typing"),
  };
}

it("preserves the current writer when a browser reconnect closes during authorization", async () => {
  const f = await fixture((run) => run(), undefined, "browser");
  f.session.close();
  f.list();
  await f.session.settled;

  expect(f.writer()).toBe("writer");
  expect(f.onRevoked).not.toHaveBeenCalled();
  expect(f.attach).not.toHaveBeenCalled();
});

describe("an app's exclusive lease", () => {
  it("is never claimed when the app closes while its attach is still authorizing", async () => {
    const f = await fixture((run) => run());
    f.session.close();
    f.list();
    // The attach gives up here, after its authorization settled.
    await f.session.settled;
    expect(f.onRevoked).not.toHaveBeenCalled();
    expect(f.writer()).toBe("writer");
    expect(f.attach).not.toHaveBeenCalled();
  });

  it("is never claimed when the app closes during project admission", async () => {
    const admitted = Promise.withResolvers<void>();
    const admission = vi.fn(async (run: () => Promise<unknown>) => { await admitted.promise; return run(); });
    const f = await fixture(admission);
    f.list();
    await vi.waitFor(() => expect(admission).toHaveBeenCalled());
    f.session.close();
    admitted.resolve();
    await admission.mock.results[0]!.value;
    expect(f.onRevoked).not.toHaveBeenCalled();
    expect(f.writer()).toBe("writer");
    expect(f.attach).not.toHaveBeenCalled();
  });

  it("is never claimed when project admission refuses the attach", async () => {
    const f = await fixture(async () => { throw new Error("refused"); });
    f.list();
    await vi.waitFor(() => expect(f.sink.close).toHaveBeenCalled());
    expect(f.onRevoked).not.toHaveBeenCalled();
    expect(f.writer()).toBe("writer");
  });

  it.each([
    ["before the attach", 0, async () => false, 0],
    ["before the claim", 1, async () => false, 1],
    ["after the app closed during it", 1, async (close: () => void) => { close(); return true; }, 1],
  ])("is never claimed when the check answers no %s", async (_name, passing, last, attached) => {
    let close = () => {};
    const confirmLease = vi.fn(() => last(close));
    for (let index = 0; index < passing; index++) confirmLease.mockResolvedValueOnce(true);
    const f = await fixture((run) => run(), confirmLease);
    close = f.session.close;
    f.list();
    if (attached) (await f.runtime()).emit("replay-end", { nextSeq: 0 });
    await vi.waitFor(() => expect(confirmLease).toHaveBeenCalledTimes(passing + 1));
    await new Promise((resolve) => setImmediate(resolve));
    expect([f.attach.mock.calls.length, f.joined.mock.calls.length, f.writer()]).toEqual([attached, 0, "writer"]);
  });

  it("is claimed once the runtime confirmed the attach, input waits for it, and the app is told after that", async () => {
    const f = await fixture((run) => run());
    f.list();
    const { emit } = await f.runtime();
    f.session.receive({ type: "input", terminalRef: REF, data: "early" });
    for (const type of ["attached", "replay-start", "snapshot"]) emit(type);
    // The role it has now.
    expect(f.sink.send.mock.calls[0]![0]).toMatchObject({ type: "attached", ownership: "observer" });
    await Promise.resolve();
    expect([f.joined.mock.calls.length, f.stream.send.mock.calls.length, f.writer()]).toEqual([0, 0, "writer"]);
    const writers: string[] = [];
    f.sink.send.mockImplementation((frame: { type: string; ownership?: string }) => { if (frame.ownership === "writer") writers.push(f.writer()); });
    emit("output", { seq: 6, data: "x" });
    emit("canonical-size", { canonicalSize: { cols: 90, rows: 30 } });
    emit("replay-end", { nextSeq: 7 });
    await vi.waitFor(() => expect(f.stream.send).toHaveBeenCalledWith({ type: "input", terminalRef: REF, data: "early" }));
    expect(f.onRevoked).toHaveBeenCalledOnce();
    // The other writer had lost the lease when the app was told that it has it.
    expect(writers).toEqual(["observer"]);
    expect(f.sink.send.mock.calls.at(-1)![0]).toMatchObject({ type: "attached", ownership: "writer", nextSeq: 7, canonicalSize: { cols: 90, rows: 30 } });
    emit("output", { seq: 7, data: "y" });
    expect(f.sink.send.mock.calls.at(-1)![0]).toMatchObject({ type: "output", seq: 7 });
  });

  it.each([
    ["fails", (runtime: { onError(error: Error): void }) => runtime.onError(new Error("gone"))],
    ["ends", (runtime: { onClose(): void }) => runtime.onClose()],
  ])("is never claimed, or given up at once, when the runtime %s and the app's transport closes later", async (_name, fail) => {
    const admitted = Promise.withResolvers<void>();
    const admission = vi.fn(async (run: () => Promise<unknown>) => run());
    const waiting = await fixture(admission);
    waiting.list();
    const runtime = await waiting.runtime();
    admission.mockImplementation(async (run) => { await admitted.promise; return run(); });
    runtime.emit("attached");
    runtime.emit("replay-end", { nextSeq: 0 });
    await vi.waitFor(() => expect(admission).toHaveBeenCalledTimes(2));
    fail(runtime);
    expect(waiting.sink.close).toHaveBeenCalledOnce();
    admitted.resolve();
    await admission.mock.results[1]!.value;
    await new Promise((resolve) => setImmediate(resolve));
    expect(waiting.joined).not.toHaveBeenCalled();
    expect(waiting.writer()).toBe("writer");

    const holding = await fixture((run) => run());
    holding.list();
    const held = await holding.runtime();
    held.emit("attached");
    held.emit("replay-end", { nextSeq: 0 });
    await vi.waitFor(() => expect(holding.joined).toHaveBeenCalled());
    fail(held);
    expect(holding.detach).toHaveBeenCalledWith(expect.anything(), holding.joined.mock.calls[0]![0].viewerId);
    holding.session.receive({ type: "input", terminalRef: REF, data: "late" });
    await new Promise((resolve) => setImmediate(resolve));
    expect(holding.stream.send).not.toHaveBeenCalled();
  });

  it.each(["its replay", "its second admission", "its authorization"])("has 30 s in all, and fails without it when %s does not finish", async (stuck) => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    const admitted = Promise.withResolvers<void>();
    const admission = vi.fn(async (run: () => Promise<unknown>) => run());
    const f = await fixture(admission);
    f.session.receive({ type: "input", terminalRef: REF, data: "early" });
    if (stuck !== "its authorization") {
      f.list();
      const { emit } = await f.runtime();
      admission.mockImplementation(async (run) => { await admitted.promise; return run(); });
      emit("attached");
      if (stuck === "its second admission") emit("replay-end", { nextSeq: 0 });
    }
    await vi.advanceTimersByTimeAsync(29_000);
    expect(f.sink.close).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(1_000);
    expect(f.sink.send.mock.calls.at(-1)![0]).toEqual({ type: "error", code: "attach_failed", message: "Shell attach failed" });
    expect(f.sink.close).toHaveBeenCalledOnce();
    expect(f.stream.close).toHaveBeenCalledTimes(stuck === "its authorization" ? 0 : 1);
    // Whatever was stuck comes through now, before the transport has closed.
    f.list();
    admitted.resolve();
    if (stuck === "its replay") (await f.runtime()).emit("replay-end", { nextSeq: 0 });
    await vi.advanceTimersByTimeAsync(10);
    expect(f.joined).not.toHaveBeenCalled();
    expect(f.stream.send).not.toHaveBeenCalled();
    expect(f.attach).toHaveBeenCalledTimes(stuck === "its authorization" ? 0 : 1);
    expect(f.writer()).toBe("writer");
  });

  it("is not claimed when the last check answers after those 30 s, also while no timer could run", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    const confirmLease = vi.fn(async () => { vi.setSystemTime(Date.now() + 30_000); return true; }).mockResolvedValueOnce(true);
    const f = await fixture((run) => run(), confirmLease);
    f.list();
    const { emit } = await f.runtime();
    emit("attached");
    emit("replay-end", { nextSeq: 0 });
    await vi.waitFor(() => expect(f.sink.close).toHaveBeenCalledOnce());
    expect(f.sink.send.mock.calls.at(-1)![0]).toMatchObject({ type: "error", code: "attach_failed" });
    expect(f.stream.close).toHaveBeenCalled();
    expect(f.joined).not.toHaveBeenCalled();
  });

  it("asks for no second admission after the app detached during the replay", async () => {
    const admission = vi.fn(async (run: () => Promise<unknown>) => run());
    const f = await fixture(admission);
    f.list();
    (await f.runtime()).emit("attached");
    f.session.close();
    await f.session.settled;
    expect(admission).toHaveBeenCalledOnce();
  });

  it("is not ended by that limit once it is held", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    const f = await fixture((run) => run());
    f.list();
    const { emit } = await f.runtime();
    emit("attached");
    emit("replay-end", { nextSeq: 0 });
    await vi.waitFor(() => expect(f.joined).toHaveBeenCalled());
    await vi.advanceTimersByTimeAsync(60_000);
    expect(f.sink.close).not.toHaveBeenCalled();
  });

  it.each([
    ["fails", (runtime: { onError(error: Error): void }) => runtime.onError(new Error("attach failed"))],
    ["ends", (runtime: { onClose(): void }) => runtime.onClose()],
  ])("is never claimed when the attach %s after its first frames", async (_name, fail) => {
    const f = await fixture((run) => run());
    f.sink.close.mockImplementation(() => { f.session.close(); });
    f.list();
    const runtime = await f.runtime();
    runtime.emit("attached");
    runtime.emit("snapshot");
    fail(runtime);
    expect(f.sink.close).toHaveBeenCalled();
    expect(f.stream.close).toHaveBeenCalled();
    runtime.emit("replay-end", { nextSeq: 0 });
    await new Promise((resolve) => setImmediate(resolve));
    expect(f.joined).not.toHaveBeenCalled();
    expect(f.writer()).toBe("writer");
  });

  it("is never claimed when the app closes while its confirmed attach is admitted again", async () => {
    const admitted = Promise.withResolvers<void>();
    const admission = vi.fn(async (run: () => Promise<unknown>) => run());
    const f = await fixture(admission);
    f.list();
    const { emit } = await f.runtime();
    admission.mockImplementation(async (run) => { await admitted.promise; return run(); });
    emit("replay-end", { nextSeq: 0 });
    await vi.waitFor(() => expect(admission).toHaveBeenCalledTimes(2));
    f.session.close();
    admitted.resolve();
    await admission.mock.results[1]!.value;
    expect(f.joined).not.toHaveBeenCalled();
    expect(f.writer()).toBe("writer");
  });

  it("is never claimed when the terminal's project refuses the app before the attach is confirmed", async () => {
    const admission = vi.fn(async (run: () => Promise<unknown>) => run());
    const f = await fixture(admission);
    f.sink.close.mockImplementation(() => { f.session.close(); });
    f.list();
    const { emit } = await f.runtime();
    admission.mockRejectedValue(new Error("refused"));
    emit("attached");
    emit("replay-end", { nextSeq: 0 });
    await vi.waitFor(() => expect(f.stream.close).toHaveBeenCalled());
    expect(f.joined).not.toHaveBeenCalled();
    expect(f.writer()).toBe("writer");
  });
});
