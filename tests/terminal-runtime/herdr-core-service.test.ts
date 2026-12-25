import { EventEmitter } from "node:events";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { HcSocket } from "@matrix-os/herdr-core-client/client";
import {
  ensureHerdrCore,
  herdrCoreSocketPath,
  HerdrCoreUnavailableError,
} from "../../packages/terminal-runtime/src/herdr-core-service.js";
import { HerdrCoreRuntimeAdapter } from "../../packages/terminal-runtime/src/herdr-core-adapter.js";
import { createScratchCore, PINNED_HC_VERSION, realHcOrSkip, type ScratchCore } from "./helpers/real-hc.js";

const { hc, skip } = realHcOrSkip();
const cores: ScratchCore[] = [];
afterEach(async () => { await Promise.all(cores.splice(0).map((core) => core.dispose())); });

async function scratch(session?: string) {
  const core = await createScratchCore(hc!, session);
  cores.push(core);
  return core;
}

describe("herdrCoreSocketPath", () => {
  it("follows herdr-core's own layout under XDG_RUNTIME_DIR with the matrix session", () => {
    expect(herdrCoreSocketPath({ XDG_RUNTIME_DIR: "/run/user/1000" })).toBe("/run/user/1000/herdr-core/matrix.sock");
    expect(herdrCoreSocketPath({ XDG_RUNTIME_DIR: "/run/user/1000", HC_SESSION: "default" })).toBe("/run/user/1000/herdr-core/default.sock");
  });

  it("refuses an environment without XDG_RUNTIME_DIR or with an unsafe session name", () => {
    expect(() => herdrCoreSocketPath({})).toThrow(HerdrCoreUnavailableError);
    expect(() => herdrCoreSocketPath({ XDG_RUNTIME_DIR: "/run/user/1", HC_SESSION: "../x" })).toThrow(HerdrCoreUnavailableError);
  });
});

describe.skipIf(skip)("ensureHerdrCore against a real core", () => {
  it("ensureHerdrCore starts the unit and returns the socket", async () => {
    const core = await scratch();
    const startUnit = vi.fn(async () => { await core.start(); });

    const result = await ensureHerdrCore({
      socketPath: core.socketPath,
      mode: { managed: true, expectedVersion: PINNED_HC_VERSION, startUnit },
    });

    expect(startUnit).toHaveBeenCalledTimes(1);
    expect(result).toEqual({ socketPath: core.socketPath, version: PINNED_HC_VERSION, managed: true });
    // The core is really serving: hc itself can list on it.
    await expect(core.hcJson(["ls"])).resolves.toMatchObject({ terminals: [] });
  }, 30_000);

  it("does not start a unit when the managed core already answers", async () => {
    const core = await scratch();
    await core.start();
    const startUnit = vi.fn(async () => undefined);

    await expect(ensureHerdrCore({
      socketPath: core.socketPath,
      mode: { managed: true, expectedVersion: PINNED_HC_VERSION, startUnit },
    })).resolves.toMatchObject({ version: PINNED_HC_VERSION });
    expect(startUnit).not.toHaveBeenCalled();
  }, 30_000);

  it("self-host: connects to the owner's running core without restarting it", async () => {
    const core = await scratch();
    await core.start();
    const before = await core.hcJson(["server", "status"]) as { pid: number };

    const result = await ensureHerdrCore({ socketPath: core.socketPath, mode: { managed: false } });

    expect(result).toEqual({ socketPath: core.socketPath, version: PINNED_HC_VERSION, managed: false });
    const after = await core.hcJson(["server", "status"]) as { pid: number };
    expect(after.pid).toBe(before.pid);
  }, 30_000);

  it("self-host: a core that is not running is reported, never started", async () => {
    const core = await scratch();
    await expect(ensureHerdrCore({ socketPath: core.socketPath, mode: { managed: false } }))
      .rejects.toMatchObject({ reason: "not_running" });
  }, 30_000);

  it("managed: a core of another version is incompatible and is not restarted", async () => {
    const core = await scratch();
    const child = await core.start();
    const startUnit = vi.fn(async () => undefined);

    await expect(ensureHerdrCore({
      socketPath: core.socketPath,
      mode: { managed: true, expectedVersion: "0.0.1", startUnit },
    })).rejects.toMatchObject({ reason: "incompatible" });
    expect(startUnit).not.toHaveBeenCalled();
    expect(child.exitCode).toBeNull();
  }, 30_000);

  // Fault detected (Codex review of stack #4094, P1-2): after a bundle update the
  // old core kept running, and the runtime reported herdr incompatible forever.
  it("managed: a running core of another version is restarted once, and its terminals are still there", async () => {
    const core = await scratch();
    let child = await core.start();
    const running = await core.hcJson(["run", "--bg", "--", "sh", "-c", "sleep 300"]) as { address: string };
    let restarts = 0;
    const mode = {
      managed: true as const,
      // Stands in for the update: the running core is the old version until its unit restarts.
      get expectedVersion() { return restarts > 0 ? PINNED_HC_VERSION : "0.0.1"; },
      startUnit: async () => undefined,
      restartUnit: async () => {
        restarts += 1;
        const exited = new Promise((done) => child.once("exit", done));
        child.kill("SIGKILL");
        await exited;
        child = await core.start();
      },
    };
    const options = { socketPath: core.socketPath, mode };
    // A status poll and a terminal call arrive together; one restart serves both.
    const adapter = new HerdrCoreRuntimeAdapter({ ...options, homePath: core.root });
    const [handle, tabs] = await Promise.all([
      ensureHerdrCore(options),
      adapter.findTabsByInternalName(`matrix-h-${"d".repeat(32)}`, []).finally(() => adapter.close()),
    ]);
    expect([handle.version, tabs]).toEqual([PINNED_HC_VERSION, {}]);
    expect(restarts).toBe(1);
    const listed = await core.hcJson(["ls"]) as { terminals: Array<{ address: string }> };
    expect(listed.terminals.map((terminal) => terminal.address)).toEqual([running.address]);
  }, 40_000);

  it("managed: a core still on another version after its restart is incompatible, and is not restarted again", async () => {
    const core = await scratch();
    await core.start();
    const restartUnit = vi.fn(async () => undefined);
    const options = {
      socketPath: core.socketPath, startWaitMs: 300,
      mode: { managed: true as const, expectedVersion: "0.0.1", startUnit: async () => undefined, restartUnit },
    };
    await expect(ensureHerdrCore(options)).rejects.toMatchObject({ reason: "incompatible" });
    await expect(ensureHerdrCore(options)).rejects.toMatchObject({ reason: "incompatible" });
    expect(restartUnit).toHaveBeenCalledTimes(1);
  }, 30_000);
});

/** Failure injection only: a socket that answers the handshake with another protocol generation. */
function fakeCore(hello: Record<string, unknown>): () => HcSocket {
  return () => {
    const socket = new EventEmitter() as EventEmitter & HcSocket;
    socket.write = () => {
      setImmediate(() => socket.emit("data", Buffer.from(`${JSON.stringify({ jsonrpc: "2.0", id: 0, result: hello })}\n`)));
      return true;
    };
    socket.destroy = () => undefined;
    return socket;
  };
}

describe("ensureHerdrCore failure injection", () => {
  it("self-host: refuses a different protocol generation", async () => {
    await expect(ensureHerdrCore({
      socketPath: "/unused.sock",
      mode: { managed: false },
      openSocket: fakeCore({ version: "9.0.0", generation: 2, framed: true, features: [] }),
    })).rejects.toMatchObject({ reason: "incompatible" });
  });

  it("bounds the handshake at the timeout", async () => {
    const silent = () => {
      const socket = new EventEmitter() as EventEmitter & HcSocket;
      socket.write = () => true;
      socket.destroy = () => undefined;
      return socket;
    };
    const started = Date.now();
    await expect(ensureHerdrCore({ socketPath: "/unused.sock", mode: { managed: false }, openSocket: silent, timeoutMs: 200 }))
      .rejects.toMatchObject({ reason: "timeout" });
    expect(Date.now() - started).toBeLessThan(2_000);
  });

  it("managed: a unit that never brings the core up is reported, not waited on forever", async () => {
    const refused = () => {
      const socket = new EventEmitter() as EventEmitter & HcSocket;
      socket.write = () => true;
      socket.destroy = () => undefined;
      setImmediate(() => socket.emit("error", Object.assign(new Error("refused"), { code: "ENOENT" })));
      return socket;
    };
    const startUnit = vi.fn(async () => undefined);
    await expect(ensureHerdrCore({
      socketPath: "/unused.sock",
      mode: { managed: true, expectedVersion: PINNED_HC_VERSION, startUnit },
      openSocket: refused,
      startWaitMs: 300,
    })).rejects.toMatchObject({ reason: "not_running" });
    expect(startUnit).toHaveBeenCalledTimes(1);
  });
});

describe("readPinnedHerdrCoreVersion", () => {
  it("reads the bundle's version file, prefers the env override, and rejects junk", async () => {
    const { mkdtemp, writeFile, symlink, rm } = await import("node:fs/promises");
    const { tmpdir } = await import("node:os");
    const { join } = await import("node:path");
    const { readPinnedHerdrCoreVersion } = await import("../../packages/terminal-runtime/src/herdr-core-service.js");
    const dir = await mkdtemp(join(tmpdir(), "hcv-"));
    try {
      const file = join(dir, "HERDR_CORE_VERSION");
      await expect(readPinnedHerdrCoreVersion({}, file)).resolves.toBeNull();
      await writeFile(file, "0.1.23\n");
      await expect(readPinnedHerdrCoreVersion({}, file)).resolves.toBe("0.1.23");
      await expect(readPinnedHerdrCoreVersion({ MATRIX_HERDR_CORE_VERSION: "0.1.24" }, file)).resolves.toBe("0.1.24");
      await expect(readPinnedHerdrCoreVersion({ MATRIX_HERDR_CORE_VERSION: "latest" }, file)).resolves.toBeNull();
      const link = join(dir, "link");
      await symlink(file, link);
      await expect(readPinnedHerdrCoreVersion({}, link)).resolves.toBeNull();
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });
});
