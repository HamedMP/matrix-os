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
  const attach = vi.fn(() => ({ send: vi.fn(), close: vi.fn() }));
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
    session, attach, sink, onRevoked,
    list: () => listed.resolve([{ id: REF.workspaceId, tabs: [{ id: REF.tabId, accessScope: "owner" }] }]),
    writer: () => ownership.role(key, "person-typing"),
  };
}

describe("an app's exclusive lease", () => {
  it("is never claimed when the app closes while its attach is still authorizing", async () => {
    const f = await fixture((run) => run());
    f.session.close();
    f.list();
    await new Promise((resolve) => setTimeout(resolve, 50));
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
    await new Promise((resolve) => setTimeout(resolve, 20));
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

  it("is claimed once the attach is admitted", async () => {
    const f = await fixture((run) => run());
    f.list();
    await vi.waitFor(() => expect(f.attach).toHaveBeenCalled());
    expect(f.onRevoked).toHaveBeenCalledOnce();
    expect(f.writer()).toBe("observer");
  });
});
