// Failure injection only (spec 2772 plan): a fake socket stands in for a core
// that stalls. Mapping behavior is asserted against a real core elsewhere.
import { EventEmitter } from "node:events";
import { afterEach, describe, expect, it } from "vitest";
import type { HcSocket } from "@matrix-os/herdr-core-client/client";
import { HerdrCoreRuntimeAdapter } from "../../packages/terminal-runtime/src/herdr-core-adapter.js";
import { createScratchCore, PINNED_HC_VERSION, realHcOrSkip, type ScratchCore } from "./helpers/real-hc.js";

const SESSION = `matrix-h-${"c".repeat(32)}`;

function silentCore(): HcSocket {
  const socket = new EventEmitter() as EventEmitter & HcSocket;
  socket.write = () => true;
  socket.destroy = () => undefined;
  return socket;
}

describe("herdr adapter failure injection", () => {
  it("bounds every hc call at its timeout and reports unavailable", async () => {
    const adapter = new HerdrCoreRuntimeAdapter({
      socketPath: "/unused.sock", homePath: "/", callTimeoutMs: 200,
      mode: { managed: false }, openSocket: silentCore,
    });
    const started = Date.now();
    await expect(adapter.findTabByInternalName(SESSION, "matrix-tab-x")).rejects.toMatchObject({ code: "unavailable" });
    await expect(adapter.subscribeWorkspace(SESSION, { paneIds: [], onEvent: () => undefined })).rejects.toMatchObject({ code: "unavailable" });
    expect(Date.now() - started).toBeLessThan(2_000);
  });
});

const { hc, skip } = realHcOrSkip();
const cores: ScratchCore[] = [];
afterEach(async () => { await Promise.all(cores.splice(0).map((core) => core.dispose())); });

describe.skipIf(skip)("herdr adapter across a core restart", () => {
  it("reports unavailable while the core is down and works again once it is back", async () => {
    const core = await createScratchCore(hc!);
    cores.push(core);
    const first = await core.start();
    const adapter = new HerdrCoreRuntimeAdapter({
      socketPath: core.socketPath, homePath: core.root,
      mode: { managed: true, expectedVersion: PINNED_HC_VERSION, startUnit: async () => undefined },
    });
    try {
      const tab = await adapter.createTab(SESSION, { internalName: "matrix-tab-a", cwd: "" });
      first.kill("SIGKILL");
      await new Promise((done) => first.once("exit", done));
      await expect(adapter.findTabByInternalName(SESSION, "matrix-tab-a")).rejects.toMatchObject({ code: "unavailable" });
      await core.start();
      // The terminal lived on in its holder; the new core lists it again.
      await expect(adapter.findTabByInternalName(SESSION, "matrix-tab-a")).resolves.toEqual(tab);
    } finally {
      adapter.close();
    }
  }, 40_000);
});
