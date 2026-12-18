import { createHash, createPublicKey, randomBytes, randomUUID, verify } from "node:crypto";
import { lstat, mkdir, mkdtemp, readFile, readdir, rename, rm, symlink, utimes, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { AuthStatus } from "@desktop/main/auth/auth-service";
import { createDesktopPairing } from "@desktop/main/desktop-pairing";

const prompt = vi.hoisted(() => vi.fn());
vi.mock("@desktop/main/mac-activity/dialog", () => ({ showMacActivityDialog: prompt }));

const machineId = "2fef49db-4468-47b1-a35e-c70d149a7aaf";
const origin = "https://matrix.test";
const ownerId = "user_owner";
const dirs: string[] = [];
const pairings: ReturnType<typeof createDesktopPairing>[] = [];

type PairingTestOptions = Omit<Parameters<typeof createDesktopPairing>[0], "desktopLinkAvailable"> & {
  desktopLinkAvailable?: boolean;
};

function createPairing(options: PairingTestOptions) {
  // These cases are the macOS dialogs; other platforms are covered below.
  const pairing = createDesktopPairing({ platform: "darwin", desktopLinkAvailable: true, ...options });
  pairings.push(pairing);
  return pairing;
}

const safeStorage = {
  isEncryptionAvailable: () => true,
  encryptString: vi.fn((text: string) => Buffer.from(text).reverse()),
  decryptString: (blob: Buffer) => Buffer.from(blob).reverse().toString("utf8"),
};

afterEach(async () => {
  vi.clearAllMocks();
  prompt.mockReset();
  for (const pairing of pairings.splice(0)) pairing.dispose();
  await Promise.all(dirs.splice(0).map(dir => rm(dir, { recursive: true, force: true })));
});

async function setup(scope: { ownerId?: string; origin?: string; userData?: string; runtimeSlot?: string } = {}) {
  const userData = scope.userData ?? await mkdtemp(join(tmpdir(), "matrix-test-pair-"));
  if (!scope.userData) dirs.push(userData);
  const testOwner = scope.ownerId ?? ownerId;
  const testOrigin = scope.origin ?? origin;

  const authStatus = vi.fn<() => AuthStatus>(() => ({
    signedIn: true, userId: testOwner, platformHost: testOrigin, handle: "primary",
    runtimeSlot: scope.runtimeSlot ?? "primary", authGeneration: 0,
  }));
  const auth = { getStatus: authStatus, getToken: () => "test-bearer", getGatewayOrigin: () => testOrigin };
  const state = { machineId, revision: 0, deviceId: null as string | null };
  const nonce = randomBytes(32).toString("base64url");
  let challengedDevice: string | undefined;
  let enrolledPublicKey: ReturnType<typeof createPublicKey> | undefined;
  let actionNonce: string | undefined;
  const fetchFn = vi.fn<typeof fetch>(async (input, init) => {
    const url = new URL(input.toString());
    expect(url.origin).toBe(testOrigin);
    expect(url.searchParams.get("runtime")).toBe(scope.runtimeSlot ?? null);
    const headers = new Headers(init?.headers);
    expect(headers.get("authorization")).toBe("Bearer test-bearer");
    expect(init?.redirect).toBe("error");
    if (url.pathname === "/api/desktop-pairing" && (!init?.method || init.method === "GET")) {
      return Response.json(state);
    }
    if (url.pathname === "/api/desktop-pairing/challenge" && init?.method === "POST") {
      const body = JSON.parse(String(init.body)) as { deviceId: string; revision: number };
      expect(body.revision).toBe(state.revision);
      challengedDevice = body.deviceId;
      return Response.json({ machineId, ...body, nonce, expiresAt: Date.now() + 60_000 });
    }
    if (url.pathname === "/api/desktop-pairing/pair" && init?.method === "POST") {
      const body = JSON.parse(String(init.body)) as { nonce: string; publicKey: string; signature: string };
      const publicBytes = Buffer.from(body.publicKey, "base64url");
      const publicKey = createPublicKey({ key: publicBytes, format: "der", type: "spki" });
      const deviceId = createHash("sha256").update(publicBytes).digest("hex");
      expect(deviceId).toBe(challengedDevice);
      expect(body.nonce).toBe(nonce);
      const proof = JSON.stringify(["matrix-desktop-pairing-v1", testOwner, machineId, deviceId, state.revision, nonce]);
      expect(verify(null, Buffer.from(proof), publicKey, Buffer.from(body.signature, "base64url"))).toBe(true);
      enrolledPublicKey = publicKey;
      state.deviceId = deviceId;
      state.revision++;
      return Response.json(state);
    }
    if (url.pathname === "/api/desktop-pairing/action-challenge" && init?.method === "POST") {
      const body = JSON.parse(String(init.body)) as { deviceId: string; revision: number };
      expect(body).toEqual({ deviceId: state.deviceId, revision: state.revision });
      actionNonce = randomBytes(32).toString("base64url");
      return Response.json({ machineId, ...body, nonce: actionNonce, expiresAt: Date.now() + 60_000 });
    }
    if (url.pathname === "/api/desktop-pairing/verify-action" && init?.method === "POST") {
      const body = JSON.parse(String(init.body)) as { nonce: string; signature: string };
      expect(Object.keys(body).sort()).toEqual(["nonce", "signature"]);
      expect(body.nonce).toBe(actionNonce);
      actionNonce = undefined;
      const proof = JSON.stringify(["matrix-desktop-pairing-action-v1", testOwner, machineId, state.deviceId, state.revision, body.nonce]);
      expect(verify(null, Buffer.from(proof), enrolledPublicKey!, Buffer.from(body.signature, "base64url"))).toBe(true);
      return Response.json(state);
    }
    if (url.pathname === `/api/desktop-pairing/${state.deviceId}` && init?.method === "DELETE") {
      expect(headers.get("If-Match")).toBe(`"desktop-pairing-${machineId}-${state.deviceId}-${state.revision}"`);
      expect(JSON.parse(String(init.body))).toEqual({ revision: state.revision });
      state.deviceId = null;
      state.revision++;
      return Response.json(state);
    }
    throw new Error(`Unexpected pairing route: ${url.pathname}`);
  });

  const deps = { auth, safeStorage, window: () => null, userData, fetchFn };
  const create = () => createPairing(deps);
  const enroll = async (response = 1) => {
    const pairing = create();
    prompt.mockResolvedValueOnce({ response }).mockResolvedValueOnce({ response: 0 });
    await pairing.open();
    expect(state.revision).toBe(1);
    prompt.mockClear();
    fetchFn.mockClear();
    return pairing;
  };
  return { authStatus, deps, state, fetchFn, create, userData, enroll };
}

it.each(["device", "chat-full-access"])("sweeps stale %s files while idle, preserves links and grace, and stops on disposal", async (recordType) => {
  const { create, userData } = await setup();
  const directory = join(userData, "desktop-pairing");
  const keyName = `${recordType}-${"a".repeat(64)}.bin`;
  const temporaryName = () => `${keyName}.${randomUUID()}.tmp`;
  const now = Date.now();
  const old = new Date(now - 2 * 60 * 60_000);
  const recent = new Date(now - 58 * 60_000 - 30_000);
  const staleName = temporaryName();
  const recentName = temporaryName();
  const linkName = temporaryName();
  const linkTarget = join(userData, "symlink-target");
  await mkdir(directory, { mode: 0o700 });
  await writeFile(linkTarget, "keep");
  await symlink(linkTarget, join(directory, linkName));
  async function writeKeyFile(name: string, date: Date) {
    const path = join(directory, name);
    await writeFile(path, "encrypted", { mode: 0o600 });
    await utimes(path, date, date);
  }
  await writeKeyFile(keyName, old);
  await writeKeyFile(staleName, old);
  await writeKeyFile(recentName, recent);

  vi.useFakeTimers();
  vi.setSystemTime(now);
  const pairing = create();
  try {
    pairing.cancel();
    await vi.advanceTimersByTimeAsync(60_000);
    await vi.waitFor(async () => expect(await readdir(directory)).not.toContain(staleName));
    expect(await readdir(directory)).toContain(recentName);
    expect(await readdir(directory)).toContain(keyName);
    expect((await lstat(join(directory, linkName))).isSymbolicLink()).toBe(true);
    expect(await readFile(linkTarget, "utf8")).toBe("keep");

    await vi.advanceTimersByTimeAsync(60_000);
    await vi.waitFor(async () => expect(await readdir(directory)).not.toContain(recentName));

    pairing.dispose();
    expect(vi.getTimerCount()).toBe(0);
    await writeKeyFile(staleName, old);
    await vi.advanceTimersByTimeAsync(120_000);
    expect(await readdir(directory)).toContain(staleName);
  } finally {
    pairing.dispose();
    vi.useRealTimers();
  }
});

it("persists pair identity across a client restart and disconnects only after explicit consent", async () => {
  const { create, state, fetchFn, userData } = await setup();
  prompt.mockResolvedValueOnce({ response: 1 }).mockResolvedValueOnce({ response: 0 });
  await create().open();
  expect(state.revision).toBe(1);
  expect(state.deviceId).toMatch(/^[a-f0-9]{64}$/);
  const lastId = state.deviceId;
  expect(prompt.mock.calls[0]?.[1]).toMatchObject({
    buttons: ["Cancel", "Pair This Mac", "Pair and Allow Chat Full Access"], defaultId: 0, cancelId: 0,
  });
  expect(safeStorage.encryptString).toHaveBeenCalledTimes(1);
  const dir = join(userData, "desktop-pairing");
  const [file, ...extra] = await readdir(dir);
  expect(extra).toEqual([]);
  const path = join(dir, file!);
  expect((await lstat(path)).mode & 0o777).toBe(0o600);
  expect((await readFile(path)).toString("utf8")).not.toContain(safeStorage.encryptString.mock.calls[0]?.[0]);

  prompt.mockClear();
  prompt.mockResolvedValueOnce({ response: 1 }).mockResolvedValueOnce({ response: 0 });
  await create().open();
  expect(prompt.mock.calls[0]?.[1]).toMatchObject({
    buttons: ["Done", "Disconnect This Mac", "Allow Chat Full Access", "Allow Desktop Link Full Access"], defaultId: 0, cancelId: 0,
  });
  expect(state).toEqual({ machineId, revision: 2, deviceId: null });
  expect(fetchFn.mock.calls.filter(([, init]) => init?.method === "DELETE")).toHaveLength(1);

  prompt.mockResolvedValueOnce({ response: 1 }).mockResolvedValueOnce({ response: 0 });
  await create().open();
  expect(state).toEqual({ machineId, revision: 3, deviceId: lastId });
  expect(safeStorage.encryptString).toHaveBeenCalledTimes(1);
});

it("concurrently opens only one dialog and cancels the operation explicitly", async () => {
  const { create, fetchFn, userData } = await setup();
  let resolvePrompt!: (answer: { response: number }) => void;
  const awaitingConsent = new Promise<{ response: number }>(resolve => { resolvePrompt = resolve; });
  prompt.mockReturnValueOnce(awaitingConsent);
  const pairing = create();
  const pending = pairing.open();
  await vi.waitFor(() => expect(prompt).toHaveBeenCalledTimes(1));
  await pairing.open();
  expect(prompt).toHaveBeenCalledTimes(1);
  pairing.cancel();
  expect(prompt.mock.calls[0]?.[1].signal.aborted).toBe(true);
  resolvePrompt({ response: 1 });
  await pending;
  expect(fetchFn).toHaveBeenCalledTimes(1);
  expect(await readdir(userData)).toEqual([]);
});

it("checks the active account again after consent even if no cancellation callback ran", async () => {
  const { create, authStatus, fetchFn, userData } = await setup();
  prompt.mockImplementationOnce(async () => {
    authStatus.mockReturnValue({ signedIn: true, userId: "other-owner", platformHost: origin, handle: "primary",
      runtimeSlot: "primary", authGeneration: 1 });
    return { response: 1 };
  }).mockResolvedValueOnce({ response: 0 });
  await create().open();
  expect(fetchFn).toHaveBeenCalledTimes(1);
  expect(safeStorage.encryptString).not.toHaveBeenCalled();
  expect(await readdir(userData)).toEqual([]);
});

it("leaves an unused Mac unpaired when the user cancels", async () => {
  const { create, fetchFn, userData } = await setup();
  prompt.mockResolvedValueOnce({ response: 0 });
  await create().open();
  expect(fetchFn).toHaveBeenCalledTimes(1);
  expect(await readdir(userData)).toEqual([]);
});

it("does not offer to replace another Mac", async () => {
  const { create, state, fetchFn, userData } = await setup();
  state.deviceId = "a".repeat(64);
  state.revision = 7;
  prompt.mockResolvedValueOnce({ response: 0 });
  await create().open();
  expect(prompt).toHaveBeenCalledWith(null, expect.objectContaining({
    message: "Another Mac is paired to this Computer.", buttons: ["OK"],
  }));
  expect(fetchFn).toHaveBeenCalledTimes(1);
  expect(await readdir(userData)).toEqual([]);
});

it("reconciles a lost pair reply without sending another mutation", async () => {
  const { create, state, fetchFn } = await setup();
  const transport = fetchFn.getMockImplementation()!;
  fetchFn.mockImplementation(async (...args) => {
    const response = await transport(...args);
    if (args[0].toString().endsWith("/pair")) {
      await response.body?.cancel();
      throw new Error("Disconnected after commit");
    }
    return response;
  });
  prompt.mockResolvedValueOnce({ response: 1 }).mockResolvedValueOnce({ response: 0 });
  await create().open();
  expect(state.revision).toBe(1);
  expect(fetchFn.mock.calls.filter(([url]) => url.toString().endsWith("/pair"))).toHaveLength(1);
  expect(fetchFn.mock.calls.filter(([url]) => url.toString().endsWith("/desktop-pairing"))).toHaveLength(2);
  expect(prompt.mock.calls.at(-1)?.[1].message).toBe("This Mac is paired.");
});

it("reads an ambiguous disconnect after reconnection without repeating the write", async () => {
  const { create, state, fetchFn } = await setup();
  prompt.mockResolvedValueOnce({ response: 1 }).mockResolvedValueOnce({ response: 0 });
  await create().open();
  fetchFn.mockClear();
  const transport = fetchFn.getMockImplementation()!;
  fetchFn.mockImplementation(async (...args) => {
    const response = await transport(...args);
    if (args[1]?.method === "DELETE") {
      await response.body?.cancel();
      throw new Error("Disconnected after commit");
    }
    return response;
  });
  prompt.mockResolvedValueOnce({ response: 1 }).mockResolvedValueOnce({ response: 0 });
  await create().open();
  expect(state.revision).toBe(2);
  expect(fetchFn.mock.calls.map(([, init]) => init?.method)).toEqual(["GET", "GET", "DELETE", "GET"]);
  expect(prompt.mock.calls.at(-1)?.[1].message).toBe("This Mac is disconnected.");
});

it("cannot send the Matrix credential outside the selected primary HTTPS origin", async () => {
  const { deps, fetchFn } = await setup();
  const mismatchedAuth = { ...deps.auth, getGatewayOrigin: () => "https://other.matrix.test" };
  const insecureAuth = { ...deps.auth, getGatewayOrigin: () => "http://matrix.test" };
  const otherSlotAuth = { ...deps.auth, getStatus: () => ({ ...deps.auth.getStatus(), runtimeSlot: "preview" }) };
  prompt.mockResolvedValue({ response: 0 });
  for (const auth of [mismatchedAuth, insecureAuth, otherSlotAuth]) await createPairing({ ...deps, auth }).open();
  expect(fetchFn).not.toHaveBeenCalled();
  expect(prompt).toHaveBeenCalledTimes(3);
});

it("fails closed when the Computer changed before the signed proof", async () => {
  const { create, fetchFn, state } = await setup();
  const transport = fetchFn.getMockImplementation()!;
  fetchFn.mockImplementation(async (...args) => {
    const response = await transport(...args);
    if (!args[0].toString().endsWith("/challenge")) return response;
    const challenge = await response.json() as object;
    return Response.json({ ...challenge, machineId: "9797ec1f-666c-4a68-9505-918060fbecc3" });
  });
  prompt.mockResolvedValueOnce({ response: 1 }).mockResolvedValueOnce({ response: 0 });
  await create().open();
  expect(state.revision).toBe(0);
  expect(fetchFn.mock.calls.some(([url]) => url.toString().endsWith("/pair"))).toBe(false);
});

it("refuses symlinked key files and leaves their targets unchanged", async () => {
  const { create, fetchFn, userData } = await setup();
  prompt.mockResolvedValueOnce({ response: 1 }).mockResolvedValueOnce({ response: 0 });
  await create().open();
  const dir = join(userData, "desktop-pairing");
  const [file] = await readdir(dir);
  const path = join(dir, file!);
  const target = join(userData, "another-file");
  await writeFile(target, "target", { mode: 0o600 });
  await rm(path);
  await symlink(target, path);
  fetchFn.mockClear();
  prompt.mockResolvedValueOnce({ response: 0 });
  await create().open();
  expect(fetchFn).toHaveBeenCalledTimes(1);
  expect((await lstat(path)).isSymbolicLink()).toBe(true);
  expect(await readFile(target, "utf8")).toBe("target");
});

it("does not create a key or grant an action when the current Mac is unpaired", async () => {
  const { create, state, fetchFn, userData } = await setup();
  const pairing = create();
  expect(await pairing.acquireActionPairing(new AbortController())).toBeNull();
  state.deviceId = "b".repeat(64);
  state.revision = 2;
  expect(await pairing.acquireActionPairing(new AbortController())).toBeNull();
  expect(fetchFn.mock.calls.map(([, init]) => init?.method)).toEqual(["GET", "GET"]);
  expect(await readdir(userData)).toEqual([]);
});

it("proves possession of the enrolled key and keeps a fresh lease until it is closed", async () => {
  const { enroll, fetchFn } = await setup();
  const pairing = await enroll();
  const grant = new AbortController();
  const admission = new AbortController();
  const lease = await pairing.acquireActionPairing(grant, admission.signal);
  expect(lease).not.toBeNull();
  expect(fetchFn.mock.calls.map(([url]) => new URL(url.toString()).pathname)).toEqual([
    "/api/desktop-pairing", "/api/desktop-pairing/action-challenge", "/api/desktop-pairing/verify-action",
  ]);
  expect(prompt).not.toHaveBeenCalled();
  expect(safeStorage.encryptString).toHaveBeenCalledTimes(1);
  admission.abort();
  expect(await lease!.check()).toBe(true);
  lease!.close();
  lease!.close();
  expect(await lease!.check()).toBe(false);
  expect(grant.signal.aborted).toBe(false);
});

it("polls an active pairing and revokes grants after re-pairing the same device", async () => {
  const { enroll, state } = await setup();
  const pairing = await enroll();
  vi.useFakeTimers();
  const grant = new AbortController();
  try {
    const lease = await pairing.acquireActionPairing(grant);
    expect(lease).not.toBeNull();
    await vi.advanceTimersByTimeAsync(3_000);
    expect(grant.signal.aborted).toBe(false);
    state.revision += 2;
    await vi.advanceTimersByTimeAsync(3_000);
    expect(grant.signal.reason).toBe("revoked");
    expect(await lease!.check()).toBe(false);
    expect(vi.getTimerCount()).toBe(0);
  } finally {
    pairing.cancel();
    vi.useRealTimers();
  }
});

it("reads a fresh status without revoking the grant when an earlier caller cancels", async () => {
  const { enroll, fetchFn, state } = await setup();
  const pairing = await enroll();
  const grant = new AbortController();
  const lease = (await pairing.acquireActionPairing(grant))!;
  const caller = new AbortController();
  let finish!: (response: Response) => void;
  fetchFn.mockClear();
  fetchFn.mockReturnValueOnce(new Promise(resolve => { finish = resolve; }));
  try {
    const canceled = lease.check(caller.signal);
    const kept = lease.check();
    caller.abort();
    expect(await canceled).toBe(false);
    expect(grant.signal.aborted).toBe(false);
    finish(Response.json(state));
    expect(await kept).toBe(true);
    expect(fetchFn).toHaveBeenCalledTimes(2);
  } finally {
    lease.close();
  }
});

it("cannot authorize an action from a watchdog read started before that action", async () => {
  const { enroll, fetchFn, state } = await setup();
  const pairing = await enroll();
  vi.useFakeTimers();
  try {
    const grant = new AbortController();
    const lease = (await pairing.acquireActionPairing(grant))!;
    const priorState = { ...state };
    let finish!: (response: Response) => void;
    fetchFn.mockClear();
    fetchFn.mockReturnValueOnce(new Promise(resolve => { finish = resolve; }));
    await vi.advanceTimersByTimeAsync(3_000);
    expect(fetchFn).toHaveBeenCalledTimes(1);
    state.deviceId = null;
    state.revision++;
    const action = lease.check();
    finish(Response.json(priorState));
    expect(await action).toBe(false);
    expect(grant.signal.reason).toBe("revoked");
    expect(fetchFn).toHaveBeenCalledTimes(2);
  } finally {
    pairing.cancel();
    vi.useRealTimers();
  }
});

it("does not retry a 502 from an in-flight watchdog read at a delivery boundary", async () => {
  const { enroll, fetchFn } = await setup();
  const pairing = await enroll();
  vi.useFakeTimers();
  try {
    const grant = new AbortController();
    const lease = (await pairing.acquireActionPairing(grant))!;
    const read = Promise.withResolvers<Response>();
    fetchFn.mockClear();
    fetchFn.mockReturnValueOnce(read.promise);
    await vi.advanceTimersByTimeAsync(3_000);
    expect(fetchFn).toHaveBeenCalledTimes(1);

    const retryBadGateway = vi.fn(() => true);
    const delivery = lease.check(undefined, retryBadGateway);
    read.resolve(new Response(null, { status: 502 }));
    await expect(delivery).resolves.toBe(false);
    expect(grant.signal.reason).toBe("revoked");
    expect(retryBadGateway).not.toHaveBeenCalled();
    expect(fetchFn).toHaveBeenCalledTimes(1);
  } finally {
    pairing.cancel();
    vi.useRealTimers();
  }
});

it("fails closed on a pairing status outage and cannot resume an old grant", async () => {
  const { enroll, fetchFn } = await setup();
  const pairing = await enroll();
  const grant = new AbortController();
  const lease = (await pairing.acquireActionPairing(grant))!;
  fetchFn.mockRejectedValueOnce(new Error("Disconnected"));
  expect(await lease.check()).toBe(false);
  expect(grant.signal.reason).toBe("revoked");
  expect(await lease.check()).toBe(false);
});

it("does not retry an action proof after losing its reply", async () => {
  const { enroll, fetchFn } = await setup();
  const pairing = await enroll();
  const transport = fetchFn.getMockImplementation()!;
  fetchFn.mockImplementation(async (...args) => {
    const response = await transport(...args);
    if (new URL(args[0].toString()).pathname.endsWith("/verify-action")) {
      await response.body?.cancel();
      throw new Error("Lost action proof reply");
    }
    return response;
  });
  const grant = new AbortController();
  expect(await pairing.acquireActionPairing(grant)).toBeNull();
  expect(grant.signal.reason).toBe("revoked");
  expect(fetchFn.mock.calls.filter(([url]) => new URL(url.toString()).pathname.endsWith("/verify-action"))).toHaveLength(1);
});

it("invalidates an active lease after the signed-in Matrix identity changes", async () => {
  const { enroll, authStatus, fetchFn } = await setup();
  const pairing = await enroll();
  const grant = new AbortController();
  const lease = (await pairing.acquireActionPairing(grant))!;
  fetchFn.mockClear();
  authStatus.mockReturnValue({ signedIn: true, userId: "other-owner", platformHost: origin, handle: "primary",
    runtimeSlot: "primary", authGeneration: 1 });
  expect(await lease.check()).toBe(false);
  expect(fetchFn).not.toHaveBeenCalled();
  expect(grant.signal.reason).toBe("revoked");
});

it("invalidates ongoing authorization on confirmed disconnect before mutating the pairing", async () => {
  const { enroll, fetchFn, state } = await setup();
  const pairing = await enroll();
  const grant = new AbortController();
  const lease = (await pairing.acquireActionPairing(grant))!;
  const transport = fetchFn.getMockImplementation()!;
  fetchFn.mockImplementation(async (...args) => {
    if (args[1]?.method === "DELETE") {
      expect(grant.signal.reason).toBe("revoked");
      expect(await lease.check()).toBe(false);
      expect(await pairing.acquireActionPairing(new AbortController())).toBeNull();
    }
    return transport(...args);
  });
  prompt.mockResolvedValueOnce({ response: 1 }).mockResolvedValueOnce({ response: 0 });
  await pairing.open();
  expect(state).toEqual({ machineId, revision: 2, deviceId: null });
});

it("cannot mint a lease from a successful proof reply after local cancellation", async () => {
  const { enroll, fetchFn } = await setup();
  const pairing = await enroll();
  const transport = fetchFn.getMockImplementation()!;
  let complete!: () => void;
  let proofSent = false;
  fetchFn.mockImplementation(async (...args) => {
    const response = await transport(...args);
    if (new URL(args[0].toString()).pathname.endsWith("/verify-action")) {
      await new Promise<void>(resolve => {
        complete = resolve;
        proofSent = true;
      });
    }
    return response;
  });
  const grant = new AbortController();
  const pending = pairing.acquireActionPairing(grant);
  await vi.waitFor(() => expect(proofSent).toBe(true));
  pairing.cancel();
  complete();
  expect(await pending).toBeNull();
  expect(grant.signal.reason).toBe("revoked");
});

it("removes stale leases synchronously when the main process cancels pairing", async () => {
  const { enroll } = await setup();
  const pairing = await enroll();
  const grant = new AbortController();
  const lease = (await pairing.acquireActionPairing(grant))!;
  pairing.cancel();
  expect(grant.signal.reason).toBe("revoked");
  expect(await lease.check()).toBe(false);
});

it("keeps existing pairings supervised until the owner expressly allows Chat Full Access", async () => {
  const { enroll, state, create, fetchFn } = await setup();
  const pairing = await enroll();
  expect(await pairing.acquireFullAccessPairing(new AbortController())).toBeNull();
  expect(fetchFn.mock.calls.map(([, init]) => init?.method)).toEqual(["GET"]);
  prompt.mockResolvedValueOnce({ response: 2 }).mockResolvedValueOnce({ response: 0 });
  await pairing.open();
  expect(prompt.mock.calls[0]?.[1]).toMatchObject({
    detail: expect.stringContaining("Mac Verification"),
    buttons: ["Done", "Disconnect This Mac", "Allow Chat Full Access", "Allow Desktop Link Full Access"],
  });
  expect(state.revision).toBe(1);
  expect(fetchFn.mock.calls.every(([, init]) => init?.method === "GET")).toBe(true);
  const lease = await create().acquireFullAccessPairing(new AbortController());
  try {
    expect(await lease?.check()).toBe(true);
  } finally {
    lease?.close();
  }
});

it("keeps permission from the original pairing consent across restart and elapsed time", async () => {
  const { enroll, create, state } = await setup();
  await enroll(2);
  vi.useFakeTimers({ toFake: ["Date"] });
  try {
    vi.setSystemTime(Date.now() + 24 * 60 * 60_000);
    const restarted = create();
    const operation = new AbortController();
    const lease = await restarted.acquireFullAccessPairing(operation);
    try {
      expect(await lease?.check()).toBe(true);
      expect(prompt).not.toHaveBeenCalled();
      state.revision++;
      expect(await lease?.check()).toBe(false);
      expect(operation.signal.reason).toBe("revoked");
      expect(await restarted.acquireFullAccessPairing(new AbortController())).toBeNull();
    } finally {
      lease?.close();
    }
  } finally {
    vi.useRealTimers();
  }
});

it("revokes permission and stops an active Full Access lease without disconnecting the Mac", async () => {
  const { enroll, create, state, fetchFn } = await setup();
  const pairing = await enroll(2);
  const operation = new AbortController();
  const lease = await pairing.acquireFullAccessPairing(operation);
  expect(await lease?.check()).toBe(true);
  fetchFn.mockClear();
  prompt.mockResolvedValueOnce({ response: 2 }).mockResolvedValueOnce({ response: 0 });
  await pairing.open();
  expect(prompt.mock.calls[0]?.[1].buttons).toEqual(["Done", "Disconnect This Mac", "Revoke Chat Full Access", "Allow Desktop Link Full Access"]);
  expect(operation.signal.reason).toBe("revoked");
  expect(await lease?.check()).toBe(false);
  expect(state.revision).toBe(1);
  expect(fetchFn.mock.calls.every(([, init]) => init?.method === "GET")).toBe(true);
  const restarted = create();
  expect(await restarted.acquireFullAccessPairing(new AbortController())).toBeNull();
  const supervised = await restarted.acquireActionPairing(new AbortController());
  try {
    expect(await supervised?.check()).toBe(true);
  } finally {
    supervised?.close();
  }
});

it("preserves bounded ordinary action capacity during Full Access and revokes only Full Access", async () => {
  const { enroll, fetchFn } = await setup();
  const pairing = await enroll(2);
  const fullAccessOperation = new AbortController();
  const fullAccess = await pairing.acquireFullAccessPairing(fullAccessOperation);
  const ordinary = [new AbortController(), new AbortController(), new AbortController()];
  const ordinaryLeases = [];
  try {
    expect(await fullAccess?.check()).toBe(true);
    expect(await pairing.acquireActionPairing(fullAccessOperation)).toBeNull();
    for (const operation of ordinary) {
      const lease = await pairing.acquireActionPairing(operation);
      ordinaryLeases.push(lease);
      expect(lease).not.toBeNull();
    }
    fetchFn.mockClear();
    expect(await pairing.acquireActionPairing(new AbortController())).toBeNull();
    expect(fetchFn).not.toHaveBeenCalled();

    prompt.mockResolvedValueOnce({ response: 2 }).mockResolvedValueOnce({ response: 0 });
    await pairing.open();
    expect(fullAccessOperation.signal.reason).toBe("revoked");
    expect(await fullAccess?.check()).toBe(false);
    expect(ordinary.every(operation => !operation.signal.aborted)).toBe(true);
    for (const lease of ordinaryLeases) expect(await lease?.check()).toBe(true);
  } finally {
    fullAccess?.close();
    for (const lease of ordinaryLeases) lease?.close();
  }
});

it("cannot consent to a changed pairing and keeps its approval prompt usable", async () => {
  const { enroll, state, create } = await setup();
  const pairing = await enroll();
  prompt.mockImplementationOnce(async () => {
    state.revision++;
    return { response: 2 };
  }).mockResolvedValueOnce({ response: 0 });
  await pairing.open();
  expect(await create().acquireFullAccessPairing(new AbortController())).toBeNull();
  expect(prompt.mock.calls.at(-1)?.[1].message).toBe("Mac pairing could not be confirmed.");
});

it("fails closed on an unreadable consent record and leaves ordinary pairing available", async () => {
  const { enroll, create, userData } = await setup();
  const pairing = await enroll(2);
  const operation = new AbortController();
  const lease = await pairing.acquireFullAccessPairing(operation);
  expect(await lease?.check()).toBe(true);
  const directory = join(userData, "desktop-pairing");
  const paths = await readdir(directory);
  expect(paths).toHaveLength(2);
  const record = paths.find(path => path.startsWith("chat-full-access-"))!;
  await writeFile(join(directory, record), "corrupt");
  expect(await lease?.check()).toBe(false);
  expect(operation.signal.reason).toBe("revoked");
  const restarted = create();
  expect(await restarted.acquireFullAccessPairing(new AbortController())).toBeNull();
  const supervised = await restarted.acquireActionPairing(new AbortController());
  try {
    expect(await supervised?.check()).toBe(true);
  } finally {
    supervised?.close();
  }
});

it("keeps Full Access blocked after a disk error and offers a durable revocation retry", async () => {
  const { enroll, create, userData } = await setup();
  const pairing = await enroll(2);
  const operation = new AbortController();
  const lease = await pairing.acquireFullAccessPairing(operation);
  expect(await lease?.check()).toBe(true);
  const directory = join(userData, "desktop-pairing");
  const path = join(directory, (await readdir(directory)).find(file => file.startsWith("chat-full-access-"))!);
  const heldRecord = join(userData, "original-consent");
  prompt.mockImplementationOnce(async () => {
    await rename(path, heldRecord);
    await mkdir(path);
    return { response: 2 };
  }).mockResolvedValueOnce({ response: 0 });
  await pairing.open();
  expect(prompt.mock.calls.at(-1)?.[1].message).toBe("Chat Full Access could not be revoked.");
  expect(operation.signal.reason).toBe("revoked");
  await rm(path, { recursive: true });
  await rename(heldRecord, path);
  expect(await pairing.acquireFullAccessPairing(new AbortController())).toBeNull();

  prompt.mockClear();
  prompt.mockResolvedValueOnce({ response: 2 }).mockResolvedValueOnce({ response: 0 });
  await pairing.open();
  expect(prompt.mock.calls[0]?.[1].buttons).toEqual(["Done", "Disconnect This Mac", "Retry Chat Full Access Revocation", "Allow Desktop Link Full Access"]);
  expect(prompt.mock.calls.at(-1)?.[1].message).toBe("Chat Full Access is revoked.");
  expect(await create().acquireFullAccessPairing(new AbortController())).toBeNull();
});

// Spec 2716: pairing is the desktop link's identity, on macOS, Windows and Linux.
describe("pairing for the desktop link", () => {
  it("pairs with the selected owned runtime and keeps legacy Mac actions Primary-only", async () => {
    const slot = "owned-0a1b2c3d";
    const { deps, enroll, fetchFn, state } = await setup({ runtimeSlot: slot });
    const pairing = await enroll();
    expect((await pairing.linkIdentity(AbortSignal.timeout(500), slot))?.machineId).toBe(state.machineId);
    expect(prompt.mock.calls).toHaveLength(0);
    const operation = new AbortController();
    await expect(pairing.acquireActionPairing(operation)).resolves.toBeNull();
    expect(fetchFn.mock.calls).toHaveLength(1);

    const issueRuntimeToken = vi.fn(async () => ({ accessToken: "test-bearer", expiresAt: Date.now() + 60_000, handle: "primary" }));
    const auth = {
      ...deps.auth,
      getToken: () => "selected-primary-token",
      getStatus: () => ({ ...deps.auth.getStatus(), runtimeSlot: "primary" }),
      issueRuntimeToken,
    };
    const linking = createPairing({ ...deps, auth });
    expect((await linking.linkIdentity(AbortSignal.timeout(500), slot))?.machineId).toBe(state.machineId);
    expect(issueRuntimeToken).toHaveBeenCalledWith(slot);
  });

  it("does not offer pairing on Windows without a terminal backend", async () => {
    const { deps, state, fetchFn } = await setup();
    const onPaired = vi.fn();
    const pairing = createPairing({ ...deps, platform: "win32", desktopLinkAvailable: false, onPaired });
    prompt.mockResolvedValueOnce({ response: 1 });
    await pairing.open();
    expect(prompt).toHaveBeenCalledOnce();
    expect(prompt.mock.calls[0]?.[1]).toMatchObject({
      message: "Desktop Link is unavailable in this build.",
      buttons: ["OK"],
    });
    expect(fetchFn).not.toHaveBeenCalled();
    expect(state.revision).toBe(0);
    expect(onPaired).not.toHaveBeenCalled();
  });

  it("still offers to disconnect a previously paired Windows device without granting access", async () => {
    const { deps, state } = await setup();
    const previous = createPairing({ ...deps, platform: "win32", desktopLinkAvailable: true });
    prompt.mockResolvedValueOnce({ response: 1 }).mockResolvedValueOnce({ response: 0 });
    await previous.open();
    expect(state.revision).toBe(1);
    previous.dispose();

    const blocked = createPairing({ ...deps, platform: "win32", desktopLinkAvailable: false });
    prompt.mockClear();
    prompt.mockResolvedValueOnce({ response: 1 }).mockResolvedValueOnce({ response: 0 });
    await blocked.open();
    expect(prompt.mock.calls[0]?.[1]).toMatchObject({
      message: "This PC is paired.",
      buttons: ["Done", "Disconnect This PC"],
    });
    expect(state.deviceId).toBeNull();
    expect(state.revision).toBe(2);
  });

  it("keeps Mac Verification pairing available independently of Desktop Link", async () => {
    const { deps, state } = await setup();
    const onPaired = vi.fn();
    const pairing = createPairing({ ...deps, desktopLinkAvailable: false, onPaired });
    prompt.mockResolvedValueOnce({ response: 2 }).mockResolvedValueOnce({ response: 0 });
    await pairing.open();
    expect(prompt.mock.calls[0]?.[1].buttons).toContain("Pair and Allow Chat Full Access");
    expect(prompt.mock.calls[0]?.[1].detail).not.toContain("While Desktop Link is on");
    expect(state.revision).toBe(1);
    expect(onPaired).not.toHaveBeenCalled();
    prompt.mockResolvedValueOnce({ response: 0 });
    await pairing.open();
    expect(prompt.mock.calls.at(-1)?.[1].buttons).toEqual(["Done", "Disconnect This Mac", "Revoke Chat Full Access"]);
  });

  it("pairs a Windows PC in its own words, without Mac Verification's Full Access choice", async () => {
    const { deps, state } = await setup();
    const pairing = createPairing({ ...deps, platform: "win32" });
    prompt.mockResolvedValueOnce({ response: 1 }).mockResolvedValueOnce({ response: 0 });
    await pairing.open();
    expect(prompt.mock.calls[0]?.[1]).toMatchObject({ message: "Pair this PC?", buttons: ["Cancel", "Pair This PC"] });
    expect(prompt.mock.calls.at(-1)?.[1].message).toBe("This PC is paired.");
    expect(state.revision).toBe(1);
    prompt.mockResolvedValueOnce({ response: 0 });
    await pairing.open();
    expect(prompt.mock.calls.at(-1)?.[1]).toMatchObject({ message: "This PC is paired.", buttons: ["Done", "Disconnect This PC", "Allow Desktop Link Full Access"] });
  });

  it("gives the link this device's key only while it is the paired device at the current revision", async () => {
    const { deps, state } = await setup();
    const pairing = createPairing({ ...deps, platform: "linux" });
    expect(await pairing.linkIdentity(AbortSignal.timeout(5_000))).toBeNull();
    prompt.mockResolvedValueOnce({ response: 1 }).mockResolvedValueOnce({ response: 0 });
    await pairing.open();
    const identity = await pairing.linkIdentity(AbortSignal.timeout(5_000));
    expect(identity).toMatchObject({ origin, ownerId, machineId, deviceId: state.deviceId, revision: 1 });
    expect(identity?.privateKey.asymmetricKeyType).toBe("ed25519");
    // Paired elsewhere (another device's id at a newer revision): no identity here.
    state.deviceId = "f".repeat(64);
    state.revision = 3;
    expect(await pairing.linkIdentity(AbortSignal.timeout(5_000))).toBeNull();
  });

  // Fault detected: a desktop link opened by an earlier pairing kept running
  // through Disconnect until the revocation request came back.
  it("tells the link as pairing commits, and before the disconnect request is sent", async () => {
    const { deps, fetchFn } = await setup();
    const order: string[] = [];
    const pairing = createPairing({
      ...deps, platform: "linux", onPaired: () => order.push("paired"), onDisconnecting: () => order.push("disconnecting"),
    });
    const transport = fetchFn.getMockImplementation()!;
    fetchFn.mockImplementation(async (input, init) => {
      order.push(`${init?.method ?? "GET"} ${new URL(input.toString()).pathname}`);
      return transport(input, init);
    });
    prompt.mockResolvedValueOnce({ response: 1 }).mockResolvedValueOnce({ response: 0 });
    await pairing.open();
    expect(order.at(-1)).toBe("paired");
    order.length = 0;
    prompt.mockResolvedValueOnce({ response: 1 }).mockResolvedValueOnce({ response: 0 });
    await pairing.open();
    expect(order.indexOf("disconnecting")).toBeGreaterThan(-1);
    expect(order.indexOf("disconnecting")).toBeLessThan(order.findIndex((entry) => entry.startsWith("DELETE")));
    expect(await pairing.linkIdentity(AbortSignal.timeout(5_000))).toBeNull();
  });
});

describe("desktop link Full Access (spec 2716, D2)", () => {
  it("keeps same-account Main and owned Desktop Link grants independently revocable", async () => {
    const main = await setup();
    const owned = await setup({ userData: main.userData, runtimeSlot: "owned-0a1b2c3d" });
    const mainPairing = await main.enroll();
    const ownedPairing = await owned.enroll();
    const signal = AbortSignal.timeout(3_000);
    const mainIdentity = (await mainPairing.linkIdentity(signal))!;
    const ownedIdentity = (await ownedPairing.linkIdentity(signal))!;
    // The same physical device and pairing revision are not enough to inherit a grant.
    expect(ownedIdentity.deviceId).toBe(mainIdentity.deviceId);
    prompt.mockResolvedValueOnce({ response: 3 }).mockResolvedValueOnce({ response: 0 });
    await mainPairing.open();
    expect(await mainPairing.linkFullAccess(mainIdentity)).toBe(true);
    expect(await ownedPairing.linkFullAccess(ownedIdentity)).toBe(false);
    prompt.mockResolvedValueOnce({ response: 2 }).mockResolvedValueOnce({ response: 0 });
    await ownedPairing.open();
    expect(await ownedPairing.linkFullAccess(ownedIdentity)).toBe(true);
    prompt.mockResolvedValueOnce({ response: 2 }).mockResolvedValueOnce({ response: 0 });
    await ownedPairing.open();
    expect(await ownedPairing.linkFullAccess(ownedIdentity)).toBe(false);
    expect(await mainPairing.linkFullAccess(mainIdentity)).toBe(true);
  });
  it("is allowed and revoked in the pairing dialog, and holds only for the pairing it was given under", async () => {
    const { deps, state } = await setup();
    const revoke = vi.fn();
    const pairing = createPairing({ ...deps, platform: "win32", onLinkFullAccessRevoking: revoke });
    prompt.mockResolvedValueOnce({ response: 1 }).mockResolvedValueOnce({ response: 0 });
    await pairing.open();
    const identity = (await pairing.linkIdentity(AbortSignal.timeout(5_000)))!;
    expect(await pairing.linkFullAccess(identity)).toBe(false);
    // Paired dialog: Done, Disconnect, Allow Desktop Link Full Access.
    prompt.mockResolvedValueOnce({ response: 2 }).mockResolvedValueOnce({ response: 0 });
    await pairing.open();
    expect(prompt.mock.calls.at(-2)?.[1].buttons).toEqual(["Done", "Disconnect This PC", "Allow Desktop Link Full Access"]);
    expect(prompt.mock.calls.at(-1)?.[1].message).toBe("Desktop Link Full Access is allowed.");
    expect(await pairing.linkFullAccess(identity)).toBe(true);
    // A newer pairing revision never inherits it.
    expect(await pairing.linkFullAccess({ ...identity, revision: identity.revision + 1 })).toBe(false);
    prompt.mockResolvedValueOnce({ response: 2 }).mockResolvedValueOnce({ response: 0 });
    await pairing.open();
    expect(prompt.mock.calls.at(-2)?.[1].buttons).toContain("Revoke Desktop Link Full Access");
    expect(revoke).toHaveBeenCalledOnce();
    expect(revoke).toHaveBeenCalledWith({ origin: identity.origin, ownerId: identity.ownerId, runtimeSlot: identity.runtimeSlot });
    expect(await pairing.linkFullAccess(identity)).toBe(false);
    expect(state.revision).toBe(1);
  });

  it.each([
    { ownerId: "user_other", origin },
    { ownerId, origin: "https://other-matrix.test" },
  ])("isolates a failed revocation from $ownerId at $origin", async (otherScope) => {
    const first = await setup();
    const other = await setup({ ...otherScope, userData: first.userData });
    let selected = first;
    const pairing = createPairing({
      ...first.deps,
      platform: "win32",
      auth: {
        getStatus: () => selected.deps.auth.getStatus(),
        getToken: () => selected.deps.auth.getToken(),
        getGatewayOrigin: () => selected.deps.auth.getGatewayOrigin(),
      },
      fetchFn: (input, init) => selected.fetchFn(input, init),
    });
    async function pairAndAllow() {
      prompt.mockResolvedValueOnce({ response: 1 }).mockResolvedValueOnce({ response: 0 });
      await pairing.open();
      prompt.mockResolvedValueOnce({ response: 2 }).mockResolvedValueOnce({ response: 0 });
      await pairing.open();
      const identity = (await pairing.linkIdentity(AbortSignal.timeout(5_000)))!;
      expect(await pairing.linkFullAccess(identity)).toBe(true);
      return identity;
    }
    const firstIdentity = await pairAndAllow();
    const directory = join(first.userData, "desktop-pairing");
    const record = join(directory, (await readdir(directory)).find(file => file.startsWith("desktop-link-full-access-"))!);
    selected = other;
    const otherIdentity = await pairAndAllow();

    selected = first;
    const held = join(first.userData, "old-link-consent");
    prompt.mockImplementationOnce(async () => {
      await rename(record, held);
      await mkdir(record);
      return { response: 2 };
    }).mockResolvedValueOnce({ response: 0 });
    await pairing.open();
    expect(prompt.mock.calls.at(-1)?.[1].message).toBe("Desktop Link Full Access could not be revoked.");
    await rm(record, { recursive: true });
    await rename(held, record);

    selected = other;
    expect(await pairing.linkFullAccess(otherIdentity)).toBe(true);
    prompt.mockResolvedValueOnce({ response: 0 });
    await pairing.open();
    expect(prompt.mock.calls.at(-1)?.[1].buttons).toContain("Revoke Desktop Link Full Access");
    expect(prompt.mock.calls.at(-1)?.[1].detail).toContain("Desktop Link Full Access is allowed");

    selected = first;
    expect(await pairing.linkFullAccess(firstIdentity)).toBe(false);
    prompt.mockResolvedValueOnce({ response: 2 }).mockResolvedValueOnce({ response: 0 });
    await pairing.open();
    expect(prompt.mock.calls.at(-1)?.[1].message).toBe("Desktop Link Full Access is revoked.");
    expect(await pairing.linkFullAccess(firstIdentity)).toBe(false);
    selected = other;
    expect(await pairing.linkFullAccess(otherIdentity)).toBe(true);
  });

  it("closes permission immediately and offers retry when removing the saved grant fails", async () => {
    const { deps, userData } = await setup();
    const revoke = vi.fn();
    const pairing = createPairing({ ...deps, platform: "win32", onLinkFullAccessRevoking: revoke });
    prompt.mockResolvedValueOnce({ response: 1 }).mockResolvedValueOnce({ response: 0 });
    await pairing.open();
    const identity = (await pairing.linkIdentity(AbortSignal.timeout(5_000)))!;
    prompt.mockResolvedValueOnce({ response: 2 }).mockResolvedValueOnce({ response: 0 });
    await pairing.open();
    expect(await pairing.linkFullAccess(identity)).toBe(true);
    const directory = join(userData, "desktop-pairing");
    const record = join(directory, (await readdir(directory)).find(file => file.startsWith("desktop-link-full-access-"))!);
    const held = join(userData, "old-link-consent");
    prompt.mockImplementationOnce(async () => {
      await rename(record, held);
      await mkdir(record);
      return { response: 2 };
    }).mockResolvedValueOnce({ response: 0 });
    await pairing.open();
    expect(revoke).toHaveBeenCalledOnce();
    expect(prompt.mock.calls.at(-1)?.[1].message).toBe("Desktop Link Full Access could not be revoked.");

    await rm(record, { recursive: true });
    await rename(held, record);
    expect(await pairing.linkFullAccess(identity)).toBe(false);
    prompt.mockResolvedValueOnce({ response: 2 }).mockResolvedValueOnce({ response: 0 });
    await pairing.open();
    expect(prompt.mock.calls.at(-2)?.[1].buttons).toContain("Revoke Desktop Link Full Access");
    expect(prompt.mock.calls.at(-1)?.[1].message).toBe("Desktop Link Full Access is revoked.");
    expect(await pairing.linkFullAccess(identity)).toBe(false);
  });
});
