import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { createTerminalLiveOwnership } from "../../../packages/gateway/src/terminal-live-ownership.js";
import { createTerminalTabSession } from "../../../packages/gateway/src/terminal/tab-session.js";

const cleanup: Array<() => Promise<void>> = [];
afterEach(async () => { for (const close of cleanup.splice(0)) await close(); });

const OWNER = "user_owner";
const REF = { workspaceId: `tws_${"a".repeat(32)}`, tabId: `tt_${"b".repeat(32)}` };

async function fixture(withWorkspace: (run: () => Promise<unknown>) => Promise<unknown>) {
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
    principal: { userId: OWNER, source: "jwt" }, terminalRef: REF, client: "app", lease: "exclusive",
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

describe("an app's exclusive lease", () => {
  it("is never claimed when the app closes while its attach is still authorizing", async () => {
    const f = await fixture((run) => run());
    f.session.close();
    f.list();
    // The attach gives up here, after its authorization settled.
    await vi.waitFor(() => expect(f.detach).toHaveBeenCalled());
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

  it("is claimed once the runtime confirmed the attach, and input waits for it", async () => {
    const f = await fixture((run) => run());
    f.list();
    const { emit } = await f.runtime();
    f.session.receive({ type: "input", terminalRef: REF, data: "early" });
    for (const type of ["attached", "replay-start", "snapshot"]) emit(type);
    // The role it gets once the attach is confirmed.
    expect(f.sink.send.mock.calls[0]![0]).toMatchObject({ type: "attached", ownership: "writer" });
    await Promise.resolve();
    expect([f.joined.mock.calls.length, f.stream.send.mock.calls.length, f.writer()]).toEqual([0, 0, "writer"]);
    emit("replay-end", { nextSeq: 0 });
    await vi.waitFor(() => expect(f.stream.send).toHaveBeenCalledWith({ type: "input", terminalRef: REF, data: "early" }));
    expect(f.onRevoked).toHaveBeenCalledOnce();
    expect(f.writer()).toBe("observer");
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
