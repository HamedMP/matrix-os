// The desktop side of the desktop link (spec 2716) against the real gateway routes,
// including 2698's pairing routes: nothing links before the device is paired,
// then the computer reaches this device's core through the guard, and switching
// off, removal (a pairing disconnect) and dropped links behave as the spec says.
import { EventEmitter, once } from "node:events";
import { mkdtempSync, readFileSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createHash, generateKeyPairSync, sign } from "node:crypto";
import { serve } from "@hono/node-server";
import { createNodeWebSocket } from "@hono/node-ws";
import { Hono } from "hono";
import ts from "typescript";
import { connectHc } from "@matrix-os/herdr-core-client/client";
import { SignJWT } from "jose";
import { Kysely } from "kysely";
import { KyselyPGlite } from "kysely-pglite";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { DesktopPairingChallengeSchema, DesktopPairingStateSchema, desktopPairingProofMessage, desktopPairingRevisionTag } from "@matrix-os/contracts";
import { authMiddleware } from "../../packages/gateway/src/auth.js";
import { createHerdrAdapter } from "../../packages/gateway/src/herdr/adapter.js";
import { createDesktopLinkRegistry, type DesktopLinkRegistry } from "../../packages/gateway/src/desktop-link/registry.js";
import { readDesktopLinkConfig, registerDesktopLinkRoutes } from "../../packages/gateway/src/desktop-link/routes.js";
import type { DesktopPairingDatabase } from "../../packages/gateway/src/desktop-pairing/database.js";
import { createRuntimeDesktopPairingRoutes } from "../../packages/gateway/src/desktop-pairing/routes.js";
import { createFakeHerdrCore } from "../gateway/fixtures/fake-herdr-core-server.js";
import { fakeCore } from "./fixtures/fake-herdr-core.js";
import { testDesktopLinkAdmissionHeaders } from "../helpers/desktop-link-admission.js";
import { createDesktopLinkApprovalQueue, createDesktopLinkConsent } from "../../desktop/src/main/desktop-link/consent";
import { createDesktopLinkPreferenceStore, type DesktopLinkPreferenceStore } from "../../desktop/src/main/desktop-link/preferences";
import { createDesktopLinkService, type DesktopLinkService, type DesktopLinkServiceOptions, type DesktopLinkSocket } from "../../desktop/src/main/desktop-link/service";

const OWNER = "owner_mac";
const HANDLE = "mac-test";
const MACHINE = "6f1c2b8e-3a4d-4e5f-8a9b-0c1d2e3f4a5b";
const SECRET = "isolated-runtime-auth-for-desktop-link-service";
const JWT_SECRET = "separate-isolated-jwt-secret-for-desktop-link";
/** These cases are about the link itself: the owner approves everything (consent has its own tests). */
const ALLOW_ALL = { ask: async () => true, fullAccess: async () => false };

let db: Kysely<DesktopPairingDatabase>;
const cleanup: Array<() => Promise<void> | void> = [];

beforeAll(async () => {
  const pglite = await KyselyPGlite.create();
  db = new Kysely({ dialect: pglite.dialect });
});
beforeEach(() => {
  vi.stubEnv("MATRIX_USER_ID", OWNER);
  vi.stubEnv("MATRIX_HANDLE", HANDLE);
  vi.stubEnv("MATRIX_RUNTIME_SLOT", "primary");
  vi.stubEnv("PLATFORM_JWT_PUBLIC_KEY", "");
  vi.stubEnv("PLATFORM_JWT_SECRET", JWT_SECRET);
});
afterEach(async () => {
  for (const close of cleanup.splice(0).reverse()) await close();
  vi.unstubAllEnvs();
  await db.schema.dropTable("desktop_pairings").ifExists().execute();
});
afterAll(async () => db.destroy());

function ownerJwt(subject = OWNER, runtimeSlot = "primary"): Promise<string> {
  return new SignJWT({ handle: HANDLE, runtime_slot: runtimeSlot, gateway_url: "https://test.example" })
    .setProtectedHeader({ alg: "HS256" }).setSubject(subject).setIssuer("matrix-os-platform")
    .setAudience("matrix-os-sync").setIssuedAt().setExpirationTime("5m").sign(new TextEncoder().encode(JWT_SECRET));
}

function openFixtureSocket(url: string, headers: Record<string, string>, machineId = MACHINE): DesktopLinkSocket {
  const assertion = testDesktopLinkAdmissionHeaders(SECRET, OWNER, machineId);
  return new WebSocket(url, { headers: { ...headers, ...assertion } }) as unknown as DesktopLinkSocket;
}

async function computer(callTimeoutMs?: number, runtimeSlot = "primary", machineId = MACHINE) {
  const app = new Hono();
  app.use("*", authMiddleware(SECRET));
  const ws = createNodeWebSocket({ app });
  const registry: DesktopLinkRegistry = createDesktopLinkRegistry({
    createAdapter: (open) => createHerdrAdapter({ open, callTimeoutMs, captureQuietMs: 5, captureMaxMs: 100 }),
  });
  const env = {
    MATRIX_DESKTOP_PAIRING_ENABLED: "1", MATRIX_DESKTOP_LINK_ENABLED: "1", MATRIX_USER_ID: OWNER, MATRIX_MACHINE_ID: machineId,
    MATRIX_HANDLE: HANDLE, MATRIX_RUNTIME_SLOT: runtimeSlot, MATRIX_SUBSTRATE: runtimeSlot === "primary" ? "vps" : "owned",
  };
  vi.stubEnv("MATRIX_RUNTIME_SLOT", runtimeSlot);
  app.route("/api/desktop-pairing", await createRuntimeDesktopPairingRoutes({
    ownerDatabase: db, env, onPairingChanged: (state) => registry.pairingChanged(state),
  }));
  registerDesktopLinkRoutes({
    app, upgradeWebSocket: ws.upgradeWebSocket, ownerDatabase: db, registry,
    admissionKey: SECRET, log: () => {}, config: readDesktopLinkConfig(env),
  });
  const server = serve({ fetch: app.fetch, port: 0, hostname: "127.0.0.1" });
  ws.injectWebSocket(server);
  if (!server.listening) await once(server, "listening");
  let stopped = false;
  const stop = async () => {
    if (stopped) return;
    stopped = true;
    await registry.drain();
    server.closeAllConnections?.();
    await new Promise<void>((resolve) => { server.close(() => resolve()); });
  };
  cleanup.push(stop);
  const address = server.address();
  if (!address || typeof address === "string") throw new Error("no listener");
  return { origin: `http://127.0.0.1:${address.port}`, registry, stop };
}

function desktopKeys() {
  const keys = generateKeyPairSync("ed25519");
  const spki = keys.publicKey.export({ format: "der", type: "spki" });
  return { privateKey: keys.privateKey, publicKey: spki.toString("base64url"), deviceId: createHash("sha256").update(spki).digest("hex") };
}

/**
 * This device's 2698 pairing against the computer's real pairing routes: pair and
 * disconnect as the dialog would, and the link identity read from the gateway's
 * current pairing (as `createDesktopPairing().linkIdentity` does over HTTPS).
 */
function testPairing(origin: string, key = desktopKeys(), subject = OWNER, runtimeSlot = "primary", machineId = MACHINE) {
  const call = async (path: string, init: RequestInit = {}) => fetch(`${origin}/api/desktop-pairing${path}`, {
    ...init, signal: AbortSignal.timeout(5_000),
    headers: { Authorization: `Bearer ${await ownerJwt(subject, runtimeSlot)}`, "content-type": "application/json", ...(init.headers as Record<string, string> ?? {}) },
  });
  const read = async () => DesktopPairingStateSchema.parse(await (await call("")).json());
  return {
    key,
    async pair(): Promise<number> {
      const { revision } = await read();
      const challenge = DesktopPairingChallengeSchema.parse(await (await call("/challenge", { method: "POST", body: JSON.stringify({ deviceId: key.deviceId, revision }) })).json());
      const signature = sign(null, Buffer.from(desktopPairingProofMessage({ ownerId: subject, machineId, deviceId: key.deviceId, revision, nonce: challenge.nonce })), key.privateKey).toString("base64url");
      const paired = await call("/pair", { method: "POST", body: JSON.stringify({ nonce: challenge.nonce, publicKey: key.publicKey, signature }) });
      expect(paired.status).toBe(200);
      return revision + 1;
    },
    async unpair(): Promise<Response> {
      const { revision } = await read();
      return call(`/${key.deviceId}`, {
        method: "DELETE", body: JSON.stringify({ revision }),
        headers: { "If-Match": desktopPairingRevisionTag({ machineId, deviceId: key.deviceId, revision }) },
      });
    },
    linkIdentity: vi.fn(async (_signal: AbortSignal, slot?: string) => {
      if (slot !== undefined && slot !== runtimeSlot) return null;
      const response = await call("");
      if (!response.ok) throw new Error("pairing unavailable");
      const state = DesktopPairingStateSchema.parse(await response.json());
      return state.deviceId === key.deviceId
        ? { origin, ownerId: subject, runtimeSlot, machineId: state.machineId, deviceId: key.deviceId, revision: state.revision, privateKey: key.privateKey }
        : null;
    }),
  };
}

function mac(origin: string, options: { core?: ReturnType<typeof createFakeHerdrCore>; readInventory?: DesktopLinkServiceOptions["readInventory"]; loadPreferences?: DesktopLinkPreferenceStore["load"]; savePreferences?: DesktopLinkPreferenceStore["save"]; credential?: DesktopLinkServiceOptions["credential"]; runtimeSlot?: string } = {}) {
  const userData = mkdtempSync(join(tmpdir(), "desktop-link-"));
  cleanup.push(() => rmSync(userData, { recursive: true, force: true }));
  const pairing = testPairing(origin, undefined, OWNER, options.runtimeSlot);
  const keys = { key: pairing.key };
  const core = options.core ?? createFakeHerdrCore();
  const sockets: DesktopLinkSocket[] = [];
  const preferences = createDesktopLinkPreferenceStore(userData, () => {});
  const service: DesktopLinkService = createDesktopLinkService({
    pairing,
    credential: options.credential ?? ((slot) => ownerJwt(OWNER, slot)),
    consent: ALLOW_ALL,
    openCore: async () => core.connect(),
    readInventory: options.readInventory,
    preferences: { load: options.loadPreferences ?? preferences.load, save: options.savePreferences ?? preferences.save },
    home: tmpdir(),
    deviceName: "Hamed's MacBook Pro",
    app: { version: "0.9.0", os: "macOS 26.1" },
    createSocket: (url, headers) => {
      const socket = openFixtureSocket(url, headers);
      sockets.push(socket);
      return socket;
    },
    random: () => 0,
    log: () => {},
  });
  cleanup.push(() => service.dispose());
  const states: string[] = [];
  service.onStatus((status) => states.push(status.state));
  return { service, keys, pairing, core, sockets, states, userData };
}

const until = (check: () => boolean, ms = 5_000) => vi.waitFor(() => { if (!check()) throw new Error("waiting"); }, { timeout: ms, interval: 10 });

describe("Desktop link service", () => {
  it("links and stops the paired owned computer by its exact runtime slot", async () => {
    const runtimeSlot = "owned-0a1b2c3d";
    const { origin, registry } = await computer(undefined, runtimeSlot);
    const { service, pairing, sockets } = mac(origin, { runtimeSlot });
    await service.start();
    await pairing.pair();
    await service.enable(runtimeSlot, "Owned computer");
    await until(() => service.statuses().some(link => link.slot === runtimeSlot && link.state === "on"));
    expect(new URL((sockets[0] as unknown as WebSocket).url).searchParams.get("runtime")).toBe(runtimeSlot);
    expect(pairing.linkIdentity).toHaveBeenLastCalledWith(expect.any(AbortSignal), runtimeSlot);
    expect(registry.online(pairing.key.deviceId)).toBe(true);
    await service.disable(runtimeSlot);
    await until(() => !registry.online(pairing.key.deviceId));
  });

  it.each(["pairing", "credential"])("stopping Main does not interrupt an owned link waiting for its %s", async (step) => {
    const slot = "owned-0a1b2c3d";
    const started = Promise.withResolvers<void>();
    const resume = Promise.withResolvers<void>();
    async function pause(runtimeSlot: string | undefined, at: string) {
      if (runtimeSlot !== slot || step !== at) return;
      started.resolve();
      await resume.promise;
    }
    const key = desktopKeys();
    const primarySocket = Promise.withResolvers<DesktopLinkSocket>();
    const createSocket = vi.fn((url: string): DesktopLinkSocket => {
      const socket = { binaryType: "arraybuffer", bufferedAmount: 0, onopen: null, onmessage: null,
        onclose: null, onerror: null, send: vi.fn(), close: vi.fn() };
      if (!new URL(url).searchParams.has("runtime")) primarySocket.resolve(socket);
      return socket;
    });
    const service = createDesktopLinkService({
      pairing: { async linkIdentity(_signal, runtimeSlot) {
        await pause(runtimeSlot, "pairing");
        return runtimeSlot ? { ...key, runtimeSlot, ownerId: OWNER, origin: "https://test.example", machineId: MACHINE, revision: 1 } : null;
      } },
      async credential(runtimeSlot) { await pause(runtimeSlot, "credential"); return "fixture-token"; },
      createSocket, consent: ALLOW_ALL,
      openCore: async () => { throw new Error("No streams in this test"); },
      preferences: { load: async () => ({ computers: {} }), save: async () => {} },
      home: tmpdir(), deviceName: "Mac", app: { version: "0.9.0", os: "macOS" },
    });
    cleanup.push(() => service.dispose());
    await service.start();
    await service.enable("primary", "Main computer");
    const main = await primarySocket.promise;

    const enabling = service.enable(slot, "Owned computer");
    await started.promise;
    await service.disable("primary");
    resume.resolve();
    await enabling;

    await until(() => createSocket.mock.calls.length === 2, 1_000);
    expect(new URL(createSocket.mock.calls[1]![0]).searchParams.get("runtime")).toBe(slot);
    expect(service.statuses()).toContainEqual({ slot: "primary", computerName: "Main computer", state: "off" });
    expect(main.close).toHaveBeenCalledOnce();
  });

  it("refuses a new slot at the link cap and still lets an existing slot be switched", async () => {
    const { origin, registry } = await computer();
    const excess = "owned-000000ff";
    const saved = { enabled: false, computerName: "Paired computer", machineId: MACHINE, revision: 1 };
    const computers = {
      ...Object.fromEntries(Array.from({ length: 19 }, (_, index) => [`owned-${index.toString(16).padStart(8, "0")}`, saved])),
      primary: saved,
    };
    const { service, pairing, userData } = mac(origin, { loadPreferences: async () => ({ computers }) });
    const read = pairing.linkIdentity.getMockImplementation()!;
    pairing.linkIdentity.mockImplementation((signal, slot) => slot === excess
      ? Promise.resolve({ ...pairing.key, runtimeSlot: excess, ownerId: OWNER, origin, machineId: MACHINE, revision: 1 })
      : read(signal, slot));
    await pairing.pair();
    await service.start();

    await expect(service.enable(excess, "One too many")).rejects.toMatchObject({ reason: "unavailable" });
    await service.showPaired("One too many", excess);
    expect(service.statuses()).toHaveLength(20);
    expect(pairing.linkIdentity).not.toHaveBeenCalledWith(expect.anything(), excess);

    await service.enable("primary", "Main computer");
    await until(() => registry.online(pairing.key.deviceId));
    await service.disable("primary");
    expect((await createDesktopLinkPreferenceStore(userData).load()).computers.primary).toMatchObject({ enabled: false });
  });

  it("keeps the paired Mac reachable when a window cancels quitting", async () => {
    const { origin, registry } = await computer();
    const { service, keys, pairing, core } = mac(origin);
    const deviceId = keys.key.deviceId;
    core.add("t1", { title: "local shell", screen: "hi" });
    await service.start();
    await pairing.pair();
    await service.enable("primary", "matrix-demo");
    await until(() => service.statuses()[0]?.state === "on");

    const main = ts.createSourceFile("index.ts", readFileSync(new URL("../../desktop/src/main/index.ts", import.meta.url), "utf8"),
      ts.ScriptTarget.Latest, true);
    function findDesktopLinkQuit(node: ts.Node): ts.Expression | undefined {
      if (ts.isCallExpression(node) && node.expression.getText(main) === "startDesktopLink") {
        const [options] = node.arguments;
        const hook = options && ts.isObjectLiteralExpression(options)
          ? options.properties.find(property => ts.isPropertyAssignment(property) && property.name.getText(main) === "quitting")
          : undefined;
        return hook && ts.isPropertyAssignment(hook) ? hook.initializer : undefined;
      }
      return ts.forEachChild(node, findDesktopLinkQuit);
    }
    const hook = findDesktopLinkQuit(main);
    if (!hook) throw new Error("Desktop Link quit wiring was not found");
    const { outputText } = ts.transpileModule(`(${hook.getText(main)})(dispose);`, {
      compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.None },
    });
    const app = new EventEmitter();
    new Function("app", "dispose", outputText)(app, () => service.dispose());

    // A window veto leaves the application running after before-quit.
    app.emit("before-quit");
    expect(service.statuses()[0]?.state).toBe("on");
    expect((await registry.adapter(deviceId)!.list()).sessions.map(session => session.id)).toEqual(["t1"]);

    app.emit("before-quit");
    app.emit("will-quit");
    await until(() => !registry.online(deviceId));
  });

  it("links nothing before this device is paired, then links and serves the desktop's terminals to the computer", async () => {
    const { origin, registry } = await computer();
    const core = createFakeHerdrCore();
    core.add("t1", { title: "local shell", screen: "hi" });
    const { service, keys, pairing, states } = mac(origin, { core });
    await service.start();
    expect(service.statuses()).toEqual([]);
    await expect(service.enable("primary", "matrix-demo")).rejects.toMatchObject({ reason: "not_paired" });
    // Only the primary computer pairs with a desktop.
    await expect(service.enable("dev", "matrix-dev")).rejects.toMatchObject({ reason: "denied" });
    expect(registry.size()).toBe(0);

    await pairing.pair();
    await service.enable("primary", "matrix-demo");
    await until(() => registry.online(keys.key.deviceId));
    await until(() => service.statuses()[0]?.state === "on");
    // Its own views can now leave this device out of the computer's desktop list.
    expect(service.deviceIds()).toEqual([keys.key.deviceId]);
    expect(states).toContain("connecting");

    const listed = await registry.adapter(keys.key.deviceId)!.list();
    expect(listed.sessions.map((session) => session.id)).toEqual(["t1"]);
    // The computer's own calls reached the desktop's core through the guard.
    expect(core.calls.some((call) => call.method === "terminal.list")).toBe(true);
  });

  it("sends only the paired owner's inventory after admission and clears it on Stop", async () => {
    const gateway = await computer();
    const machines = [{ name: "independent-mac", state: "unreachable" as const }];
    const readInventory = vi.fn(async () => ({ machines, partial: true }));
    const desktop = mac(gateway.origin, { readInventory });
    await desktop.service.start();
    expect(readInventory).not.toHaveBeenCalled();
    await desktop.pairing.pair();
    await desktop.service.enable("primary", "matrix-demo");
    await until(() => gateway.registry.linked()[0]?.herdrMachines?.[0]?.name === "independent-mac");
    expect(readInventory.mock.calls).toEqual([[OWNER]]);
    expect(gateway.registry.linked()[0]).toMatchObject({ herdrMachines: machines, herdrMachinesPartial: true });
    await desktop.service.disable("primary");
    await until(() => gateway.registry.linked().length === 0);
  });

  it("switching off closes the link at once and does not reconnect", async () => {
    const { origin, registry } = await computer();
    const { service, keys, pairing } = mac(origin);
    await pairing.pair();
    await service.start();
    await service.enable("primary", "matrix-demo");
    await until(() => registry.online(keys.key.deviceId));
    await service.disable("primary");
    expect(service.statuses()[0]?.state).toBe("off");
    await until(() => !registry.online(keys.key.deviceId));
    await new Promise((resolve) => setTimeout(resolve, 700));
    expect(registry.online(keys.key.deviceId)).toBe(false);
  });

  it("stays switched off across a restart, and on when it was on", async () => {
    const { origin, registry } = await computer();
    const first = mac(origin);
    await first.pairing.pair();
    await first.service.start();
    await first.service.enable("primary", "matrix-demo");
    await until(() => registry.online(first.keys.key.deviceId));
    first.service.dispose();
    await until(() => !registry.online(first.keys.key.deviceId));

    // Same profile and key: it reconnects by itself.
    const again = createDesktopLinkService({
      pairing: first.pairing, credential: async () => ownerJwt(), consent: ALLOW_ALL,
      openCore: async () => createFakeHerdrCore().connect(), preferences: createDesktopLinkPreferenceStore(first.userData, () => {}),
      home: tmpdir(), deviceName: "desktop", app: { version: "0.9.0", os: "macOS" },
      createSocket: openFixtureSocket, log: () => {},
    });
    cleanup.push(() => again.dispose());
    await again.start();
    await until(() => registry.online(first.keys.key.deviceId));
  });

  it.each(["resolves", "rejects"])("keeps a replacement link when the signed-out dial %s", async (settlement) => {
    const { origin, registry } = await computer();
    const reading = Promise.withResolvers<void>();
    const oldCredential = Promise.withResolvers<string>();
    const credential = vi.fn(() => ownerJwt()).mockImplementationOnce(() => {
      reading.resolve();
      return oldCredential.promise;
    });
    const { service, pairing, sockets, states } = mac(origin, { credential });
    await pairing.pair();
    await service.enable("primary", "Old link");
    await reading.promise;
    await service.signedOut();
    await service.enable("primary", "Replacement");
    await until(() => service.statuses()[0]?.state === "on");

    if (settlement === "resolves") {
      const token = await ownerJwt();
      oldCredential.resolve(token);
      await expect(oldCredential.promise).resolves.toBe(token);
    } else {
      const failure = new Error("old credential unavailable");
      oldCredential.reject(failure);
      await expect(oldCredential.promise).rejects.toBe(failure);
    }
    expect(sockets).toHaveLength(1);
    expect(states.at(-1)).toBe("on");
    expect(service.statuses()).toEqual([{ slot: "primary", computerName: "Replacement", state: "on" }]);
    expect(registry.online(pairing.key.deviceId)).toBe(true);
  });

  it.each(["sign-out", "Stop", "dispose"])("ignores a startup snapshot invalidated by %s", async (transition) => {
    const { origin } = await computer();
    const load = Promise.withResolvers<Awaited<ReturnType<DesktopLinkPreferenceStore["load"]>>>();
    const { service, pairing, sockets } = mac(origin, { loadPreferences: () => load.promise });
    const revision = await pairing.pair();
    const starting = service.start();
    if (transition === "sign-out") await service.signedOut();
    else if (transition === "Stop") await service.disable("primary");
    else service.dispose();
    load.resolve({ computers: { primary: { enabled: true, computerName: "Primary", machineId: MACHINE, revision } } });
    await starting;
    expect(pairing.linkIdentity).not.toHaveBeenCalled();
    expect(service.statuses()).toEqual([]);
    expect(sockets).toEqual([]);
  });

  it.each([false, true])("persists Stop All during startup without reviving a signed-out snapshot (%s)", async (signOut) => {
    const { origin } = await computer();
    const loaded = Promise.withResolvers<void>();
    const captured = Promise.withResolvers<void>();
    const writing = Promise.withResolvers<void>();
    const allowWrite = Promise.withResolvers<void>();
    let preferences: DesktopLinkPreferenceStore;
    const { service, pairing, sockets, userData } = mac(origin, {
      async loadPreferences() {
        const snapshot = await preferences.load();
        captured.resolve();
        await loaded.promise;
        return snapshot;
      },
      async savePreferences(next) {
        if (!signOut) {
          writing.resolve();
          await allowWrite.promise;
        }
        await preferences.save(next);
      },
    });
    preferences = createDesktopLinkPreferenceStore(userData);
    const enabled = { enabled: true, computerName: "Paired computer", machineId: MACHINE, revision: 1 };
    await preferences.save({ computers: { primary: enabled, "owned-0a1b2c3d": enabled } });

    const starting = service.start();
    await captured.promise;
    let stopAcknowledged = false;
    const stopped = service.disableAll().then(() => { stopAcknowledged = true; });
    await new Promise<void>((resolve) => setImmediate(resolve));
    const beforeLoad = stopAcknowledged;
    if (signOut) await service.signedOut();
    loaded.resolve();
    if (!signOut) {
      await writing.promise;
      const beforeWrite = stopAcknowledged;
      allowWrite.resolve();
      expect(beforeWrite).toBe(false);
    }
    await stopped;

    const disabled = { ...enabled, enabled: false };
    expect(await preferences.load()).toEqual({ computers: signOut ? {} : { primary: disabled, "owned-0a1b2c3d": disabled } });
    expect(beforeLoad).toBe(false);
    await starting;
    expect(pairing.linkIdentity).not.toHaveBeenCalled();
    expect(sockets).toEqual([]);
  });

  it("records this device when reconnecting a choice saved before device IDs", async () => {
    const { origin, registry } = await computer();
    const { service, pairing, userData } = mac(origin);
    const revision = await pairing.pair();
    const preferences = createDesktopLinkPreferenceStore(userData, () => {});
    const saved = { enabled: true, computerName: "matrix-demo", machineId: MACHINE, revision };
    await preferences.save({ computers: { primary: saved } });

    await service.start();
    await until(() => service.statuses()[0]?.state === "on");

    expect(registry.online(pairing.key.deviceId)).toBe(true);
    expect(service.deviceIds()).toEqual([pairing.key.deviceId]);
    await vi.waitFor(async () => {
      expect(await preferences.load()).toEqual({
        computers: { primary: { ...saved, deviceId: pairing.key.deviceId } },
      });
    });
  });

  // Fault detected (review): every `open` the computer sent started a new connection to
  // the core, with no limit.
  it("closes the link when the computer opens streams faster than ten in ten seconds", async () => {
    const { origin, registry } = await computer();
    const { service, keys, pairing, sockets } = mac(origin);
    await pairing.pair();
    await service.start();
    await service.enable("primary", "matrix-demo");
    await until(() => registry.online(keys.key.deviceId));
    const socket = sockets.at(-1)!;
    const closes: Array<number | undefined> = [];
    const close = socket.close.bind(socket);
    socket.close = (code?: number) => { closes.push(code); close(code); };
    // As if the computer sent them: frames arrive through the socket's own message event.
    const fromComputer = (stream: number) => (socket as unknown as EventTarget)
      .dispatchEvent(new MessageEvent("message", { data: JSON.stringify({ t: "open", stream }) }));
    // The link's own streams so far count too: within eleven more opens, it closes.
    let sent = 0;
    while (closes.length === 0 && sent < 11) fromComputer(100 + sent++);
    // 4008, not 1008: a browser-style WebSocket throws on 1008 and stays open.
    expect(closes).toEqual([4008]);
    expect(sent).toBeGreaterThanOrEqual(1);
  });

  // Fault detected (review): Stop pressed while enable was still reading the pairing was
  // undone when that read finished: the link came back on after the owner stopped it.
  it("keeps the link off when Stop comes while it is being turned on", async () => {
    const { origin, registry } = await computer();
    const { service, keys, pairing, sockets } = mac(origin);
    await pairing.pair();
    await service.start();
    let release: () => void = () => {};
    const read = pairing.linkIdentity.getMockImplementation()!;
    pairing.linkIdentity.mockImplementationOnce(async (signal) => { await new Promise<void>((resolve) => { release = resolve; }); return read(signal); });
    const enabling = service.enable("primary", "matrix-demo");
    await service.disable("primary");
    release();
    await enabling;
    await new Promise((resolve) => setTimeout(resolve, 100));
    expect(sockets).toHaveLength(0);
    expect(registry.online(keys.key.deviceId)).toBe(false);
  });

  it("cancels the first pending enable when all computers are stopped", async () => {
    const { origin, registry } = await computer();
    const { service, keys, pairing, sockets, userData } = mac(origin);
    await service.start();
    await pairing.pair();
    const readStarted = Promise.withResolvers<void>();
    const finishRead = Promise.withResolvers<void>();
    const read = pairing.linkIdentity.getMockImplementation()!;
    pairing.linkIdentity.mockImplementationOnce(async (signal) => {
      readStarted.resolve();
      await finishRead.promise;
      return read(signal);
    });

    const enabling = service.enable("primary", "matrix-demo");
    await readStarted.promise;
    expect(service.statuses()).toEqual([]);
    await service.disableAll();
    finishRead.resolve();
    await enabling;

    expect(service.statuses()).toEqual([]);
    expect(sockets).toHaveLength(0);
    expect(registry.online(keys.key.deviceId)).toBe(false);
    expect(await createDesktopLinkPreferenceStore(userData, () => {}).load()).toEqual({ computers: {} });
  });

  // Fault detected (review): a connection that dropped before `ready` was never given up,
  // so the link stayed "connecting" until switched off and on.
  it("gives up a connection that is not admitted in time and dials again", async () => {
    vi.useFakeTimers({ toFake: ["setInterval", "clearInterval", "setTimeout", "clearTimeout", "Date"] });
    try {
      const userData = mkdtempSync(join(tmpdir(), "desktop-link-"));
      cleanup.push(() => rmSync(userData, { recursive: true, force: true }));
      const key = desktopKeys();
      const sockets: Array<{ closed: number | null }> = [];
      const service = createDesktopLinkService({
        pairing: { key, linkIdentity: async () => ({ origin: "https://computer.test", ownerId: OWNER, runtimeSlot: "primary", machineId: MACHINE, deviceId: key.deviceId, revision: 1, privateKey: key.privateKey }) } as never,
        credential: async () => "token", consent: ALLOW_ALL, openCore: async () => createFakeHerdrCore().connect(),
        preferences: createDesktopLinkPreferenceStore(userData, () => {}), home: tmpdir(), deviceName: "desktop", app: { version: "0.9.0", os: "macOS" },
        createSocket: () => {
          const entry = { closed: null as number | null };
          sockets.push(entry);
          return { binaryType: "", bufferedAmount: 0, onopen: null, onmessage: null, onclose: null, onerror: null, send: () => {}, close: (code?: number) => { entry.closed = code ?? 1000; } } as never;
        },
        random: () => 0, log: () => {},
      });
      cleanup.push(() => service.dispose());
      await service.start();
      await service.enable("primary", "matrix-demo");
      await vi.advanceTimersByTimeAsync(1_000);
      expect(sockets).toHaveLength(1);
      await vi.advanceTimersByTimeAsync(60_000);
      expect(sockets[0]!.closed).not.toBeNull();
      expect(sockets.length).toBeGreaterThan(1);
    } finally {
      vi.useRealTimers();
    }
  });

  // Fault detected (review): Stop closed with 1001, which the WebSocket refused, so the
  // connection stayed open and a retry could open a second one.
  it("closes the WebSocket for real when the owner turns the link off", async () => {
    const { origin, registry } = await computer();
    const { service, keys, pairing, sockets } = mac(origin);
    await pairing.pair();
    await service.start();
    await service.enable("primary", "matrix-demo");
    await until(() => registry.online(keys.key.deviceId));
    const socket = sockets.at(-1)!;
    const closes: Array<number | undefined> = [];
    const close = socket.close.bind(socket);
    socket.close = (code?: number) => { closes.push(code); close(code); };
    await service.disable("primary");
    expect(closes).toEqual([1000]);
    await until(() => !registry.online(keys.key.deviceId));
  });

  // Fault detected (review): the account restored at startup was never recorded, so signing
  // in as someone else kept the first account's computer linked to this desktop.
  it("closes the link when another account signs in over the one restored at startup", async () => {
    const { origin, registry } = await computer();
    const { service, keys, pairing } = mac(origin);
    service.seedAccount({ signedIn: true, userId: "user_a", handle: "alice" });
    await pairing.pair();
    await service.start();
    await service.enable("primary", "matrix-demo");
    await until(() => registry.online(keys.key.deviceId));
    service.authChanged({ signedIn: true, userId: "user_b", handle: "bob" });
    await until(() => !registry.online(keys.key.deviceId));
  });

  it("stops for good when the computer removes the desktop, until it is paired again", async () => {
    const { origin, registry } = await computer();
    const { service, keys, pairing } = mac(origin);
    await pairing.pair();
    await service.start();
    await service.enable("primary", "matrix-demo");
    await until(() => registry.online(keys.key.deviceId));
    // Remove on the computer is 2698's disconnect.
    expect((await pairing.unpair()).status).toBe(200);
    await until(() => service.statuses()[0]?.state === "removed");
    await new Promise((resolve) => setTimeout(resolve, 700));
    expect(registry.online(keys.key.deviceId)).toBe(false);
    await expect(service.enable("primary", "matrix-demo")).rejects.toMatchObject({ reason: "not_paired" });
    // Paired again, at a newer revision, it links again.
    expect(await pairing.pair()).toBe(3);
    await service.enable("primary", "matrix-demo");
    await until(() => registry.online(keys.key.deviceId));
  });

  it("reconnects after the link drops, and at once on wake", async () => {
    const { origin, registry } = await computer();
    const { service, keys, pairing, sockets } = mac(origin);
    await pairing.pair();
    await service.start();
    await service.enable("primary", "matrix-demo");
    await until(() => registry.online(keys.key.deviceId));
    // A network cut: the socket dies without a clean close from the gateway.
    (sockets.at(-1) as unknown as WebSocket).close(4000);
    await until(() => sockets.length === 2 && registry.online(keys.key.deviceId));
    service.wake();
    expect(registry.online(keys.key.deviceId)).toBe(true);
  });

  it("refuses an org member's credential: nothing pairs or links", async () => {
    const { origin, registry } = await computer();
    const pairing = testPairing(origin, desktopKeys(), "org_member");
    const userData = mkdtempSync(join(tmpdir(), "desktop-link-"));
    cleanup.push(() => rmSync(userData, { recursive: true, force: true }));
    const service = createDesktopLinkService({
      pairing, credential: async () => ownerJwt("org_member"), consent: ALLOW_ALL,
      openCore: async () => createFakeHerdrCore().connect(), preferences: createDesktopLinkPreferenceStore(userData, () => {}),
      home: tmpdir(), deviceName: "desktop", app: { version: "0.9.0", os: "macOS" },
      createSocket: openFixtureSocket, log: () => {},
    });
    cleanup.push(() => service.dispose());
    await service.start();
    await expect(service.enable("primary", "matrix-demo")).rejects.toMatchObject({ reason: "unavailable" });
    expect(registry.size()).toBe(0);
  });
});

describe("Desktop link service after pairing and account changes", () => {
  // Fault detected (review): a device paired before it had a saved choice (paired under
  // 2698 first, or after signing in again) showed no link at all, only "Pair this device".
  it("shows a paired device with no saved choice as off, ready to turn on", async () => {
    const { origin, registry } = await computer();
    const { service, pairing } = mac(origin);
    await pairing.pair();
    await service.start();
    expect(service.statuses()).toMatchObject([{ slot: "primary", state: "off" }]);
    expect(registry.size()).toBe(0);
    await service.enable("primary", "matrix-demo");
    await until(() => registry.online(pairing.key.deviceId));
  });

  // Fault detected (review): switching to another account or computer without signing
  // out left the link to the old computer open.
  it("closes the link when the signed-in account changes without a sign-out", async () => {
    const { origin, registry } = await computer();
    const { service, pairing } = mac(origin);
    await pairing.pair();
    await service.start();
    service.authChanged({ signedIn: true, userId: OWNER, handle: HANDLE });
    await service.enable("primary", "matrix-demo");
    await until(() => registry.online(pairing.key.deviceId));
    service.authChanged({ signedIn: true, userId: OWNER, handle: HANDLE });
    expect(registry.online(pairing.key.deviceId)).toBe(true);
    service.authChanged({ signedIn: true, userId: "someone_else", handle: "their-computer" });
    await until(() => !registry.online(pairing.key.deviceId));
  });
});

describe("Desktop link service consent (D2)", () => {
  it("bounds and expires the desktop's shared queue without sharing remembered consent", async () => {
    const approvalQueue = createDesktopLinkApprovalQueue();
    const held = Promise.withResolvers<boolean>();
    const mainAsk = vi.fn(() => held.promise);
    const ownedAsk = vi.fn(async () => false);
    const main = createDesktopLinkConsent({
      approvalQueue, ask: mainAsk, fullAccess: async () => false, dialogGapMs: 0,
    });
    const owned = createDesktopLinkConsent({
      approvalQueue, ask: ownedAsk, fullAccess: async () => false, dialogGapMs: 0, timeoutMs: 250,
    });
    const displayed = main.screenshot();
    try {
      await until(() => mainAsk.mock.calls.length === 1);
      const queued = Array.from({ length: 3 }, () => owned.screenshot());
      await until(() => approvalQueue.pending === 4);
      // Main has room on its own link, but the shared queue is already full.
      expect(await main.screenshot()).toBe(false);
      expect(await Promise.all(queued)).toEqual([false, false, false]);
      expect(ownedAsk).not.toHaveBeenCalled();
    } finally {
      held.resolve(true);
    }
    expect(await displayed).toBe(true);
    await until(() => approvalQueue.pending === 0);
    main.started("t9@123");
    expect(main.covers("t9@123")).toBe(true);
    expect(await owned.terminal({
      instance: "t9@123", action: "open", terminal: "t9", title: "Tests", program: "sh", cwd: "/Users/test",
    })).toBe(false);
    expect(ownedAsk).toHaveBeenCalledOnce();
  });

  it.each(["allow", "stop"])("serializes approval across linked computers when the first computer closes by %s", async (decision) => {
    const slot = "owned-0a1b2c3d";
    const ownedMachine = "6f1c2b8e-3a4d-4e5f-8a9b-0c1d2e3f4a5c";
    const key = desktopKeys();
    const primary = await computer();
    const pairings = new Map([["primary", testPairing(primary.origin, key)]]);
    const primaryApproval = Promise.withResolvers<boolean>();
    const primaryShown = Promise.withResolvers<AbortSignal>();
    const fullAccess = vi.fn<DesktopLinkServiceOptions["consent"]["fullAccess"]>(async () => false);
    const shown: Array<{ computer: string; time: number }> = [];
    const ask: DesktopLinkServiceOptions["consent"]["ask"] = async (computerName, _request, signal) => {
      shown.push({ computer: computerName, time: Date.now() });
      if (computerName === "Main computer") {
        primaryShown.resolve(signal);
        return primaryApproval.promise;
      }
      return true;
    };
    const core = createFakeHerdrCore();
    const service = createDesktopLinkService({
      pairing: { linkIdentity: (signal, runtimeSlot = "primary") => pairings.get(runtimeSlot)?.linkIdentity(signal, runtimeSlot) ?? Promise.resolve(null) },
      credential: (runtimeSlot) => ownerJwt(OWNER, runtimeSlot),
      consent: { ask, fullAccess },
      openCore: async () => core.connect(),
      preferences: { load: async () => ({ computers: {} }), save: async () => {} },
      home: tmpdir(), deviceName: "desktop", app: { version: "0.9.0", os: "macOS" },
      createSocket: (url, headers) => openFixtureSocket(url, headers, new URL(url).searchParams.has("runtime") ? ownedMachine : MACHINE),
    });
    cleanup.push(() => { service.dispose(); primaryApproval.resolve(false); });
    await pairings.get("primary")!.pair();
    await service.start();
    await service.enable("primary", "Main computer");
    await until(() => primary.registry.online(key.deviceId));
    const owned = await computer(undefined, slot, ownedMachine);
    const ownedPairing = testPairing(owned.origin, key, OWNER, slot, ownedMachine);
    pairings.set(slot, ownedPairing);
    await ownedPairing.pair();
    await service.enable(slot, "Owned computer");
    await until(() => owned.registry.online(key.deviceId));

    const size = { cols: 80, rows: 24 };
    const first = Promise.allSettled([primary.registry.adapter(key.deviceId)!.create(size, { argv: ["uname"] })]);
    const firstSignal = await primaryShown.promise;
    const second = Promise.allSettled([owned.registry.adapter(key.deviceId)!.create(size, { argv: ["id"] })]);
    await until(() => fullAccess.mock.calls.some(([identity]) => identity.runtimeSlot === slot));
    expect(shown.map(({ computer }) => computer)).toEqual(["Main computer"]);

    if (decision === "stop") {
      await service.disable("primary");
      expect(firstSignal.aborted).toBe(true);
      expect(owned.registry.online(key.deviceId)).toBe(true);
      // Electron has received the abort, but the native dialog has not closed yet.
      await new Promise<void>((resolve) => setImmediate(resolve));
      expect(shown.map(({ computer }) => computer)).toEqual(["Main computer"]);
    }
    const closedAt = Date.now();
    primaryApproval.resolve(true);
    expect(await first).toMatchObject([{ status: decision === "stop" ? "rejected" : "fulfilled" }]);
    expect(await second).toMatchObject([{ status: "fulfilled" }]);
    expect(shown.map(({ computer }) => computer)).toEqual(["Main computer", "Owned computer"]);
    expect(shown[1]!.time - closedAt).toBeGreaterThanOrEqual(1_000);
    expect(core.calls.filter(({ method }) => method === "terminal.run").map(({ params }) => params.argv))
      .toEqual(decision === "stop" ? [["id"]] : [["uname"], ["id"]]);
  });

  it("sets the paired start cutoff before the caller timer can expire", async () => {
    const core = fakeCore({ hello: { result: {
      version: "0.1.19", generation: 1, framed: true, features: ["framed", "attach"], matrix_start_deadline: true,
    } } });
    const link = await connectHc({ open: () => core.socket, expectedVersion: "0.1.19" });
    const startedAt = 1_800_000_000_000;
    const clock = vi.spyOn(Date, "now").mockReturnValue(startedAt);
    core.onCall(({ id }) => core.reply(id, { result: { address: "t1" } }));
    try {
      await link.call("terminal.run", { name: "Deadline check" }, 750);
      expect(core.sent.calls[0]?.params.start_deadline_ms).toBe(startedAt + 749);
    } finally {
      clock.mockRestore();
      link.close();
    }
  });

  function owner(origin: string, consent: {
    ask: (computer: string, request: unknown, signal: AbortSignal) => Promise<boolean>;
    fullAccess: () => Promise<boolean>;
  }, core = createFakeHerdrCore()) {
    const pairing = testPairing(origin);
    const userData = mkdtempSync(join(tmpdir(), "desktop-link-"));
    cleanup.push(() => rmSync(userData, { recursive: true, force: true }));
    const service = createDesktopLinkService({
      pairing, credential: async () => ownerJwt(), consent,
      openCore: async () => core.connect(), preferences: createDesktopLinkPreferenceStore(userData, () => {}),
      home: tmpdir(), deviceName: "desktop", app: { version: "0.9.0", os: "macOS" },
      createSocket: openFixtureSocket, log: () => {},
    });
    cleanup.push(() => service.dispose());
    return { pairing, service, core };
  }

  it("asks the owner, names the computer, and nothing runs when the owner declines", async () => {
    const { origin, registry } = await computer();
    const ask = vi.fn(async () => false);
    const { pairing, service, core } = owner(origin, { ask, fullAccess: async () => false });
    await pairing.pair();
    await service.start();
    await service.enable("primary", "matrix-demo");
    await until(() => registry.online(pairing.key.deviceId));
    const adapter = registry.adapter(pairing.key.deviceId)!;
    await expect(adapter.create({ cols: 80, rows: 24 }, { argv: ["uname", "-a"] })).rejects.toThrow();
    expect(core.calls.some((call) => call.method === "terminal.run")).toBe(false);
    expect(ask).toHaveBeenCalledWith("matrix-demo", { kind: "run", command: "uname -a", cwd: realpathSync(tmpdir()) }, expect.any(AbortSignal));
  });

  it("does not start a terminal after the computer times out waiting for approval", async () => {
    const { origin, registry } = await computer(750);
    const shown = Promise.withResolvers<AbortSignal>();
    const approval = Promise.withResolvers<boolean>();
    const { pairing, service, core } = owner(origin, {
      ask: (_computer, _request, signal) => {
        shown.resolve(signal);
        return approval.promise;
      },
      fullAccess: async () => false,
    });
    await pairing.pair();
    await service.start();
    await service.enable("primary", "matrix-demo");
    await until(() => registry.online(pairing.key.deviceId));
    const adapter = registry.adapter(pairing.key.deviceId)!;
    expect(await adapter.refresh()).toMatchObject({ available: true, sessions: [] });
    expect(core.sockets).toHaveLength(1);

    const failedStart = expect(adapter.create({ cols: 80, rows: 24 }, { argv: ["uname"] })).rejects.toThrow();
    const signal = await shown.promise;
    await failedStart;
    approval.resolve(true);
    await new Promise<void>((resolve) => setImmediate(resolve));

    // A fresh round trip proves this same link still works. Core would expose
    // the late terminal here if the timed-out request were dispatched.
    expect(await adapter.refresh()).toMatchObject({ available: true, sessions: [] });
    expect(core.sockets).toHaveLength(1);
    expect(core.calls.filter((call) => call.method === "terminal.run")).toEqual([]);
    await until(() => signal.aborted);
  });

  it("runs without asking while Full Access is allowed for this pairing", async () => {
    const { origin, registry } = await computer();
    const ask = vi.fn(async () => false);
    const { pairing, service, core } = owner(origin, { ask, fullAccess: async () => true });
    await pairing.pair();
    await service.start();
    await service.enable("primary", "matrix-demo");
    await until(() => registry.online(pairing.key.deviceId));
    await registry.adapter(pairing.key.deviceId)!.create({ cols: 80, rows: 24 }, { argv: ["uname"] });
    const run = core.calls.find((call) => call.method === "terminal.run");
    expect(run?.params.argv).toEqual(["uname"]);
    expect(run?.params).not.toHaveProperty("start_deadline_ms");
    expect(ask).not.toHaveBeenCalled();
  });
});
