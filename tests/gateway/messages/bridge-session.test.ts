import { chmod, mkdir, mkdtemp, readFile, readdir, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { BridgePlatformError, type MessagingBridgePlatformClient } from "../../../packages/gateway/src/messages/bridge-platform-client.js";
import { MatrixUnauthorizedError } from "../../../packages/gateway/src/messages/bridge-matrix-client.js";
import {
  BridgeSessionUnavailableError,
  bridgeSessionPath,
  createBridgeSessionProvider,
  createFileBridgeSessionStore,
} from "../../../packages/gateway/src/messages/bridge-session.js";
import { createFileBlobRoutes } from "../../../packages/gateway/src/file-blob-routes.js";

const ownerId = "user_a";
const sessionA = {
  homeserverUrl: "https://bridge.example.test",
  userId: "@mx_owner:bridge.example.test",
  accessToken: "syt_first_secret_token_value",
  deviceId: "MATRIXOSGW",
  networks: ["whatsapp" as const],
};
const sessionB = { ...sessionA, accessToken: "syt_second_secret_token_value" };

function platform(createSession: MessagingBridgePlatformClient["createSession"]): MessagingBridgePlatformClient {
  return {
    createSession,
    listLoginFlows: vi.fn(),
    startLogin: vi.fn(),
    submitLoginStep: vi.fn(),
    cancelLogin: vi.fn(async () => {}),
    listLogins: vi.fn(),
    logout: vi.fn(),
  };
}

describe("bridge session store and provider", () => {
  let root: string;
  let home: string;
  let logged: string[];

  beforeEach(async () => {
    // The secret store sits next to the home, so the home gets its own parent.
    root = await mkdtemp(join(tmpdir(), "bridge-session-"));
    home = join(root, "home");
    await mkdir(home);
    logged = [];
    for (const method of ["log", "warn", "error"] as const) {
      vi.spyOn(console, method).mockImplementation((...args: unknown[]) => {
        logged.push(args.map(String).join(" "));
      });
    }
  });

  afterEach(async () => {
    vi.restoreAllMocks();
    await rm(root, { recursive: true, force: true });
  });

  it("persists the session owner-scoped with mode 0600", async () => {
    const store = createFileBridgeSessionStore({ homePath: home });
    await store.write(ownerId, sessionA);

    const path = join(root, ".matrix-private/home/messaging-bridge-session.json");
    expect(bridgeSessionPath({ homePath: home })).toBe(path);
    expect((await stat(path)).mode & 0o777).toBe(0o600);
    expect((await stat(join(root, ".matrix-private/home"))).mode & 0o777).toBe(0o700);
    await expect(store.read(ownerId)).resolves.toEqual(sessionA);
    await expect(store.read("user_b")).resolves.toBeNull();
    expect(JSON.parse(await readFile(path, "utf8"))).toMatchObject({ version: 1, ownerId });
  });

  it("never touches another writer's in-flight temporary file", async () => {
    const store = createFileBridgeSessionStore({ homePath: home });
    await store.write(ownerId, sessionA);
    const directory = join(root, ".matrix-private/home");
    const otherWriter = join(directory, ".messaging-bridge-session.json.tmp");
    await writeFile(otherWriter, "{\"partial", { mode: 0o600 });

    await Promise.all([store.write(ownerId, sessionB), createFileBridgeSessionStore({ homePath: home }).write(ownerId, sessionA)]);

    await expect(readFile(otherWriter, "utf8")).resolves.toBe("{\"partial");
    expect((await readdir(directory)).sort()).toEqual([".messaging-bridge-session.json.tmp", "messaging-bridge-session.json"]);
    expect([sessionA, sessionB]).toContainEqual(await store.read(ownerId));
  });

  it("refuses a session file that other users can read", async () => {
    const store = createFileBridgeSessionStore({ homePath: home });
    await store.write(ownerId, sessionA);
    await chmod(bridgeSessionPath({ homePath: home }), 0o644);
    await expect(store.read(ownerId)).resolves.toBeNull();
  });

  it("keeps the access token out of the owner home, so the files routes cannot serve it", async () => {
    const store = createFileBridgeSessionStore({ homePath: home });
    await store.write(ownerId, sessionA);

    async function filesUnder(dir: string): Promise<string[]> {
      const entries = await readdir(dir, { withFileTypes: true });
      const nested = await Promise.all(entries.map((entry) => {
        const path = join(dir, entry.name);
        return entry.isDirectory() ? filesUnder(path) : Promise.resolve([path]);
      }));
      return nested.flat();
    }
    for (const file of await filesUnder(home)) {
      expect(await readFile(file, "utf8"), file).not.toContain(sessionA.accessToken);
    }
    const files = createFileBlobRoutes({ homePath: home });
    for (const path of ["system/messaging-bridge/session.json", "../.matrix-private/home/messaging-bridge-session.json"]) {
      const response = await files.request(`/blob?path=${encodeURIComponent(path)}`);
      expect(response.status, path).not.toBe(200);
      expect(await response.text()).not.toContain(sessionA.accessToken);
    }
    expect(() => bridgeSessionPath({ homePath: home, privateRootPath: join(home, "system") })).toThrow();
  });

  it("mints a session once, then serves it from the store", async () => {
    const createSession = vi.fn(async () => sessionA);
    const store = createFileBridgeSessionStore({ homePath: home });
    const provider = createBridgeSessionProvider({ ownerId, store, platform: platform(createSession) });

    await expect(provider.current()).resolves.toEqual(sessionA);
    await expect(provider.current()).resolves.toEqual(sessionA);
    const restarted = createBridgeSessionProvider({ ownerId, store, platform: platform(createSession) });
    await expect(restarted.current()).resolves.toEqual(sessionA);
    expect(createSession).toHaveBeenCalledOnce();
    await expect(provider.stored()).resolves.toEqual(sessionA);
  });

  it("forgets the stored session so neither this process nor a restart reuses its token", async () => {
    const createSession = vi.fn(async () => sessionA);
    const store = createFileBridgeSessionStore({ homePath: home });
    const provider = createBridgeSessionProvider({ ownerId, store, platform: platform(createSession) });
    await provider.current();

    await provider.forget();
    await provider.forget();
    await expect(provider.stored()).resolves.toBeNull();
    await expect(stat(bridgeSessionPath({ homePath: home }))).rejects.toMatchObject({ code: "ENOENT" });
    await expect(createBridgeSessionProvider({ ownerId, store, platform: platform(createSession) }).stored()).resolves.toBeNull();
  });

  it.each([["reading", 0], ["minting", 1], ["writing", 1]] as const)("does not cache, persist or retry with a token still %s when the session is forgotten", async (stage, sends) => {
    let release!: () => void;
    const gate = new Promise<void>((resolve) => { release = resolve; });
    let entered!: () => void;
    const reached = new Promise<void>((resolve) => { entered = resolve; });
    const files = createFileBridgeSessionStore({ homePath: home });
    await files.write(ownerId, sessionA);
    const store = { ...files, read: async (owner: string) => {
      const session = await files.read(owner);
      if (stage === "reading") { entered(); await gate; }
      return session;
    }, write: async (...args: Parameters<typeof files.write>) => {
      if (stage === "writing") { entered(); await gate; }
      return files.write(...args);
    } };
    const createSession = vi.fn(async () => {
      if (stage === "minting") { entered(); await gate; }
      return sessionB;
    });
    const provider = createBridgeSessionProvider({ ownerId, store, platform: platform(createSession) });
    const send = vi.fn(async () => { throw new MatrixUnauthorizedError(); });

    const sending = provider.withSession(send).catch((err: unknown) => err);
    await reached;
    const forgetting = provider.forget();
    release();
    await forgetting;

    expect(await sending).toBeInstanceOf(BridgeSessionUnavailableError);
    expect(send).toHaveBeenCalledTimes(sends);
    await expect(provider.stored()).resolves.toBeNull();
    await expect(stat(bridgeSessionPath({ homePath: home }))).rejects.toMatchObject({ code: "ENOENT" });
  });

  it("requests a new session exactly once after a 401, then reports unavailable", async () => {
    const createSession = vi.fn(async () => sessionB);
    const store = createFileBridgeSessionStore({ homePath: home });
    await store.write(ownerId, sessionA);
    const provider = createBridgeSessionProvider({ ownerId, store, platform: platform(createSession) });

    const seen: string[] = [];
    await expect(provider.withSession(async (session) => {
      seen.push(session.accessToken);
      if (session.accessToken === sessionA.accessToken) throw new MatrixUnauthorizedError();
      return "ok";
    })).resolves.toBe("ok");
    expect(seen).toEqual([sessionA.accessToken, sessionB.accessToken]);
    await expect(store.read(ownerId)).resolves.toEqual(sessionB);
    expect(provider.tokenRejected()).toBe(false);

    const rejecting = vi.fn(async () => {
      throw new MatrixUnauthorizedError();
    });
    await expect(provider.withSession(rejecting)).rejects.toBeInstanceOf(BridgeSessionUnavailableError);
    expect(rejecting).toHaveBeenCalledTimes(2);
    expect(createSession).toHaveBeenCalledTimes(2);
    expect(provider.tokenRejected()).toBe(true);
    expect(logged.join("\n")).not.toMatch(/syt_/);
  });

  it("propagates platform refusals such as not_enabled", async () => {
    const createSession = vi.fn(async () => {
      throw new BridgePlatformError("not_enabled");
    });
    const provider = createBridgeSessionProvider({ ownerId, store: createFileBridgeSessionStore({ homePath: home }), platform: platform(createSession) });
    await expect(provider.current()).rejects.toMatchObject({ code: "not_enabled" });
  });
});
