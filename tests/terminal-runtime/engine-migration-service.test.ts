import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, test, vi } from "vitest";
import { startEngineMigrationLifecycle } from "../../packages/terminal-runtime/src/engine-migration-service.js";
import { TerminalRuntimeSocketClient } from "../../packages/terminal-runtime/src/socket-client.js";
import { TerminalRuntimeSocketServer, type TerminalRuntimeControlApi } from "../../packages/terminal-runtime/src/socket-server.js";

test("runtime answers attach requests while a pass is still running", async () => {
  const root = await mkdtemp(join(tmpdir(), "mx-migration-"));
  const socketPath = join(root, "terminal.sock");
  const runtime = {
    attach: vi.fn(async () => ({ detach: async () => undefined, write: async () => undefined, touch: () => undefined })),
    getSnapshot: async () => undefined,
    resize: async (ref: { tabId: string }) => ({ tabs: [{ id: ref.tabId, revision: 1 }], canonicalSize: { cols: 80, rows: 24 } }),
  } as unknown as TerminalRuntimeControlApi;
  const server = new TerminalRuntimeSocketServer({ socketPath, runtime });
  const slow = Promise.withResolvers<void>();
  const run = vi.fn(() => slow.promise);
  const lifecycle = startEngineMigrationLifecycle({ run });
  try {
    await server.start();
    lifecycle.start();
    await vi.waitFor(() => expect(run).toHaveBeenCalledOnce());
    const ref = { workspaceId: `tws_${"1".repeat(32)}`, tabId: `tt_${"2".repeat(32)}` } as const;
    const client = new TerminalRuntimeSocketClient({ socketPath });
    const stream = client.attach({ ref, viewerId: "test", size: { cols: 80, rows: 24 }, mode: "soft", onFrame: () => undefined, onClose: () => undefined, onError: () => undefined });
    try { await vi.waitFor(() => expect(runtime.attach).toHaveBeenCalled()); }
    finally { stream.close(); }
  } finally {
    slow.resolve();
    await lifecycle.close();
    await server.close();
    await rm(root, { recursive: true, force: true });
  }
});
