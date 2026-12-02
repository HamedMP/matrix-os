import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createGateway, stubManagedEnv, streamDeps } from "./gateway";
import { createHome, NO_INSTALLATION, removeHome } from "./helpers";

const SOCKET = `/ws/app-os?app=term&installation=${NO_INSTALLATION}`;
let home: string;
beforeEach(async () => { stubManagedEnv(); home = await createHome(); });
afterEach(async () => { vi.unstubAllEnvs(); await removeHome(home); });

describe("registering the stream socket", () => {
  it("refuses to start without one of its services, and runs once", () => {
    const { handle } = createGateway(home);
    const deps = streamDeps(home);
    expect(() => handle.registerStreams({ ...deps, terminalEvents: undefined as never })).toThrow("event");
    for (const name of ["terminalWorkspaceRuntime", "terminalLiveOwnership", "workspaceSessionRuntimeBridge", "terminalWorkspaceProjectAdmission"]) {
      expect(() => handle.registerStreams({ ...deps, terminal: { ...deps.terminal, [name]: undefined } }), name).toThrow(name);
    }
    handle.registerStreams(deps);
    expect(() => handle.registerStreams(deps)).toThrow("already");
  });

  it("has no socket without a terminal runtime", async () => {
    const gateway = createGateway(home, { terminal: null, streams: true });
    expect((await gateway.send("GET", SOCKET)).status).toBe(404);
  });

  it("accepts no stream after close", async () => {
    const gateway = createGateway(home, { streams: true });
    expect((await gateway.send("GET", SOCKET)).status).toBe(200);
    await gateway.handle.close();
    expect((await gateway.send("GET", SOCKET)).status).toBe(503);
  });

  it("closes its sockets before it settles pending approvals", async () => {
    const gateway = createGateway(home, { streams: true });
    let finish = () => {};
    const gate = new Promise<void>((resolve) => { finish = resolve; });
    const pending = expect(gateway.handle.grants.grant(async () => { await gate; throw new Error("refused"); }, "agents.run")).rejects.toThrow("refused");
    const closing = gateway.handle.close();
    expect((await gateway.send("GET", SOCKET)).status).toBe(503);
    finish();
    await Promise.all([pending, closing]);
  });
});
