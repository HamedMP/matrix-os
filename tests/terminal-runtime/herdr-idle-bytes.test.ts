// P3 (spec 2772): idle herdr terminals send nothing. Real pinned core; runs in
// the Terminal Perf lane. Asserts bytes before idle so it cannot pass on an empty stream.
import { afterEach, describe, expect, it } from "vitest";
import { HerdrCoreRuntimeAdapter } from "../../packages/terminal-runtime/src/herdr-core-adapter.js";
import { createScratchCore, PINNED_HC_VERSION, realHcOrSkip, type ScratchCore } from "./helpers/real-hc.js";

const { hc, skip } = realHcOrSkip();
const IDLE_WINDOW_MS = Number(process.env.MATRIX_IDLE_WINDOW_MS ?? 60_000);
const SESSION = `matrix-h-${"d".repeat(32)}`;
const cleanups: Array<() => Promise<void>> = [];
afterEach(async () => { for (const cleanup of cleanups.splice(0).reverse()) await cleanup(); });

describe.skipIf(skip)("idle herdr terminals", () => {
  it(`5 idle attached terminals send 0 bytes in ${IDLE_WINDOW_MS / 1000}s after first paint`, async () => {
    const core: ScratchCore = await createScratchCore(hc!);
    cleanups.push(() => core.dispose());
    await core.start();
    const adapter = new HerdrCoreRuntimeAdapter({
      socketPath: core.socketPath, homePath: core.root,
      mode: { managed: true, expectedVersion: PINNED_HC_VERSION, startUnit: async () => undefined },
    });
    cleanups.push(async () => adapter.close());
    // Per attachment, so one working stream cannot hide four broken or closed ones.
    const bytes = [0, 0, 0, 0, 0];
    const exits: number[] = [];
    for (let i = 0; i < bytes.length; i += 1) {
      const internalName = `matrix-tab-${String(i).repeat(32)}`;
      const tab = await adapter.createTab(SESSION, { internalName, cwd: "", command: ["sh", "-c", "echo ready; exec cat"] });
      const attachment = await adapter.openAttachment(SESSION, {
        paneId: tab.paneId, internalName, size: { cols: 80, rows: 24 },
        onData: (data) => { bytes[i] += data.byteLength; },
        onExit: () => { exits.push(i); },
      });
      cleanups.push(() => attachment.close());
    }
    // First paint: every terminal has drawn something.
    const deadline = Date.now() + 10_000;
    while (bytes.some((count) => count === 0) && Date.now() < deadline) await new Promise((done) => setTimeout(done, 100));
    await new Promise((done) => setTimeout(done, 1_000));
    expect(bytes.map((count) => count > 0)).toEqual([true, true, true, true, true]);
    const before = [...bytes];
    await new Promise((done) => setTimeout(done, IDLE_WINDOW_MS));
    expect(bytes.map((count, i) => count - before[i]!)).toEqual([0, 0, 0, 0, 0]);
    // Silence from a stream that ended is not idleness.
    expect(exits).toEqual([]);
  }, IDLE_WINDOW_MS + 40_000);
});
