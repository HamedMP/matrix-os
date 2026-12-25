// The pool's bound and slot accounting (spec 2772 A2). Real-core coverage of
// attaching past one connection's 32 streams is in herdr-core-adapter.integration.
import { describe, expect, it } from "vitest";
import type { HcConnection } from "@matrix-os/herdr-core-client/client";
import { HcStreamPool } from "../../packages/terminal-runtime/src/herdr-stream-pool.js";

function fakeDialer() {
  const dialed: Array<{ connection: HcConnection; disconnect(): void; closed: boolean }> = [];
  const dial = async (): Promise<HcConnection> => {
    const listeners: Array<() => void> = [];
    const entry = {
      closed: false,
      disconnect: () => { for (const listener of listeners) listener(); },
      connection: {
        version: "0.0.0",
        call: async () => undefined,
        attach: async () => { throw new Error("unused"); },
        onDisconnect: (listener: () => void) => { listeners.push(listener); },
        close: () => { entry.closed = true; },
      } as HcConnection,
    };
    dialed.push(entry);
    return entry.connection;
  };
  return { dialed, dial };
}

describe("HcStreamPool", () => {
  it("fills each connection before dialing the next and refuses past the total", async () => {
    const { dialed, dial } = fakeDialer();
    const pool = new HcStreamPool({ dial, maxConnections: 2, streamsPerConnection: 2 });
    const leases = await Promise.all([pool.lease(), pool.lease(), pool.lease(), pool.lease()]);
    expect(dialed).toHaveLength(2);
    expect(leases.map((lease) => dialed.findIndex((entry) => entry.connection === lease.connection))).toEqual([0, 0, 1, 1]);
    await expect(pool.lease()).rejects.toMatchObject({ code: "capacity" });
    leases[1]!.release();
    leases[1]!.release();
    const reused = await pool.lease();
    expect(reused.connection).toBe(dialed[0]!.connection);
    await expect(pool.lease()).rejects.toMatchObject({ code: "capacity" });
  });

  it("drops a disconnected connection and dials a fresh one; close ends them all", async () => {
    const { dialed, dial } = fakeDialer();
    const pool = new HcStreamPool({ dial, maxConnections: 1, streamsPerConnection: 1 });
    await pool.lease();
    dialed[0]!.disconnect();
    const next = await pool.lease();
    expect(next.connection).toBe(dialed[1]!.connection);
    pool.close();
    expect(dialed[1]!.closed).toBe(true);
  });
});
