import { fireEvent, render, screen, waitFor } from "@testing-library/react-native";
import * as Notifications from "expo-notifications";
import * as SecureStore from "expo-secure-store";

import { DevicePushSettings } from "../components/settings/DevicePushSettings";
import { GatewayClient } from "../lib/gateway-client";
import { resolvePlatformApiOrigin } from "../lib/notifications/platform-devices";
import { signOutWithNotifications } from "../lib/notifications/sign-out";
import { disablePushNotifications, enablePushNotifications, type PushRegistrationSession } from "../lib/push";
import { syncPushRegistration } from "../lib/push-registration-sync";
import { jsonResponse } from "./mobile-shell-test-utils";

// Spec 652 C2: alongside each computer, the phone registers its Expo token and
// push identity with the platform, which the relay (C3, C4) sends through.
jest.mock("expo-application", () => ({ applicationId: "com.matrixos.mobile", nativeApplicationVersion: "0.2.13" }));

const ALICE = "https://app.matrix-os.com/vm/alice";
const BOB = "https://app.matrix-os.com/vm/bob";
const PLATFORM = "https://app.matrix-os.com/api/push/devices";
const TOKEN = "ExponentPushToken[delivery0000000000ab]";
// The phone's first token, kept as its private push identity after Expo rotated delivery.
const IDENTITY = "ExponentPushToken[identity0000000000ab]";
const OWNER = "user_A";
const SESSION: PushRegistrationSession = { ownerId: OWNER, gatewayUrl: ALICE, clerkToken: async () => "clerk-a" };
const SELF_HOSTED: PushRegistrationSession = { gatewayUrl: "http://127.0.0.1:4951", clerkToken: "Basic dGVzdDp0ZXN0" };
const SCOPE_KEY = "matrix_os_native_notification_scope";
const TARGETS_KEY = "matrix_os_notification_delivery_targets";

let stored: Record<string, string>;
let fetchRequest: jest.SpiedFunction<typeof fetch>;
let warn: jest.SpiedFunction<typeof console.warn>;
let gatewayRefreshes: boolean;
let gatewayRefresh: (() => Promise<Response>) | null;
let platform: (init: RequestInit | undefined) => Promise<Response>;

function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((settle) => { resolve = settle; });
  return { promise, resolve };
}

function platformCalls() {
  return fetchRequest.mock.calls.filter(([url]) => url === PLATFORM).map(([, init]) => ({
    method: init?.method,
    headers: init?.headers as Record<string, string>,
    body: JSON.parse(String(init?.body)) as Record<string, unknown>,
    signal: init?.signal,
  }));
}

function gatewayCalls() {
  return fetchRequest.mock.calls.flatMap(([url, init], order) => String(url).endsWith("/api/push/register")
    ? [{ order, method: init?.method, body: JSON.parse(String(init?.body)) as Record<string, unknown> }]
    : []);
}

function callOrder(url: string) {
  return fetchRequest.mock.calls.findIndex(([called]) => called === url);
}

/** Lets fire-and-forget work queued behind the native state queue run. */
async function settle() {
  for (let turn = 0; turn < 8; turn += 1) await new Promise((resolve) => setTimeout(resolve, 0));
}

function storeComputers(...gateways: string[]) {
  stored[TARGETS_KEY] = JSON.stringify(gateways.map((url) => [OWNER, url.slice("https://app.matrix-os.com".length)]));
}

beforeEach(() => {
  stored = {
    [SCOPE_KEY]: JSON.stringify({ ownerId: OWNER, gatewayUrl: ALICE, knownRuntimes: [] }),
    matrix_os_push_identity: IDENTITY,
    matrix_os_expo_push_token: TOKEN,
  };
  jest.mocked(SecureStore.getItemAsync).mockImplementation(async (key) => stored[key] ?? null);
  jest.mocked(SecureStore.setItemAsync).mockImplementation(async (key, value) => { stored[key] = value; });
  jest.mocked(SecureStore.deleteItemAsync).mockImplementation(async (key) => { delete stored[key]; });
  jest.mocked(Notifications.getPermissionsAsync).mockResolvedValue(
    { granted: true, status: "granted" } as Notifications.NotificationPermissionsStatus,
  );
  jest.mocked(Notifications.getExpoPushTokenAsync).mockResolvedValue({ data: TOKEN, type: "expo" });
  gatewayRefreshes = true;
  gatewayRefresh = null;
  platform = async () => jsonResponse({ id: "8d6c3f7e-2b1a-4c5d-9e8f-0a1b2c3d4e5f" });
  warn = jest.spyOn(console, "warn").mockImplementation(() => undefined);
  fetchRequest = jest.spyOn(globalThis, "fetch").mockImplementation(async (url, init) => {
    if (url === PLATFORM) return platform(init);
    if (String(url).endsWith("/api/push/status")) return jsonResponse({ enabled: true, registered: true });
    if (init?.method === "DELETE") return jsonResponse({ ok: true });
    if (JSON.parse(String(init?.body)).mode !== "refresh") return jsonResponse({ ok: true });
    return gatewayRefresh ? gatewayRefresh() : jsonResponse({ ok: true, registered: gatewayRefreshes });
  });
});

afterEach(() => {
  jest.useRealTimers();
  jest.restoreAllMocks();
});

describe("registering with the platform", () => {
  it("registers the phone with its push identity right after a computer turns push on", async () => {
    await enablePushNotifications(SESSION);

    await waitFor(() => expect(platformCalls()).toHaveLength(1));
    const [call] = platformCalls();
    expect(call.method).toBe("POST");
    expect(call.headers).toMatchObject({ Authorization: "Bearer clerk-a", "Content-Type": "application/json" });
    expect(call.body).toEqual({
      kind: "expo", token: TOKEN, identity: IDENTITY, platform: "ios", label: "Mobile app", appVersion: "0.2.13",
    });
    expect(call.signal).toBeInstanceOf(AbortSignal);
    // The computer is registered first; the platform only follows.
    expect(gatewayCalls()[0].body).toMatchObject({ mode: "enable", token: TOKEN, identity: IDENTITY });
    expect(gatewayCalls()[0].order).toBeLessThan(callOrder(PLATFORM));
  });

  it("registers again when launch or foreground refreshes a computer that has push on, and not when it is off", async () => {
    await expect(syncPushRegistration(SESSION)).resolves.toBe("registered");
    await waitFor(() => expect(platformCalls()).toHaveLength(1));
    expect(platformCalls()[0].body).toMatchObject({ token: TOKEN, identity: IDENTITY });

    gatewayRefreshes = false;
    await expect(syncPushRegistration(SESSION)).resolves.toBe("off");
    await settle();
    expect(platformCalls()).toHaveLength(1);
  });

  it("never calls the platform for a self-hosted computer", async () => {
    await enablePushNotifications(SELF_HOSTED);
    await expect(syncPushRegistration(SELF_HOSTED)).resolves.toBe("registered");
    await disablePushNotifications(SELF_HOSTED);
    await settle();

    expect(gatewayCalls().length).toBeGreaterThanOrEqual(3);
    expect(platformCalls()).toHaveLength(0);
  });

  it("does not send a token the platform would refuse", async () => {
    jest.mocked(Notifications.getExpoPushTokenAsync).mockResolvedValue({ data: "ExponentPushToken[short]", type: "expo" });

    await enablePushNotifications(SESSION);
    await settle();

    expect(gatewayCalls()).toHaveLength(1);
    expect(platformCalls()).toHaveLength(0);
  });
});

describe("when the platform fails", () => {
  function renderSwitch() {
    render(<DevicePushSettings computer={{
      nativeOwnerId: OWNER, url: ALICE, key: `${OWNER}:alice`, name: "Main Computer", address: ALICE,
      session: async () => SESSION, client: new GatewayClient(ALICE, "clerk-a"),
    }} />);
  }

  it.each([
    ["is not deployed yet", async () => jsonResponse({ error: "not_found" }, { status: 404 })],
    ["rate limits the phone", async () => jsonResponse({ error: "rate_limited" }, { status: 429 })],
    ["has a server error", async () => jsonResponse({ error: "unavailable" }, { status: 503 })],
    ["cannot be reached", async () => { throw new TypeError("Network request failed"); }],
  ])("turns the switch on and registers the computer when the platform %s", async (_case, failure) => {
    fetchRequest.mockImplementation(async (url, init) => {
      if (url === PLATFORM) return failure();
      if (String(url).endsWith("/api/push/status")) return jsonResponse({ enabled: false, registered: false });
      return jsonResponse({ ok: true });
    });
    renderSwitch();
    const push = await screen.findByRole("switch", { name: "Push notifications" });
    await waitFor(() => expect(push.props.accessibilityState?.disabled).toBeFalsy());

    fireEvent(push, "valueChange", true);

    await waitFor(() => expect(screen.getByRole("switch", { name: "Push notifications" }).props.accessibilityState)
      .toMatchObject({ checked: true, disabled: false }));
    await waitFor(() => expect(platformCalls()).toHaveLength(1));
    await settle();
    expect(screen.queryByText(/couldn.t|could not|try again/i)).toBeNull();
    expect(gatewayCalls()).toEqual([expect.objectContaining({ method: "POST", body: expect.objectContaining({ mode: "enable" }) })]);
    expect(warn).toHaveBeenCalledWith("[mobile] Platform push device update unavailable", "register", expect.anything());
    expect(JSON.stringify(warn.mock.calls)).not.toMatch(/ExponentPushToken|clerk-a/);
  });

  it("does not hold the switch while the platform is slow, and gives up after its time limit", async () => {
    jest.useFakeTimers();
    jest.spyOn(AbortSignal, "timeout").mockImplementation((milliseconds) => {
      const controller = new AbortController();
      setTimeout(() => controller.abort(new DOMException("Timed out", "TimeoutError")), milliseconds);
      return controller.signal;
    });
    platform = (init) => new Promise((_resolve, reject) => {
      init?.signal?.addEventListener("abort", () => reject(new DOMException("Aborted", "AbortError")), { once: true });
    });

    await enablePushNotifications(SESSION);
    await jest.advanceTimersByTimeAsync(0);
    expect(platformCalls()).toHaveLength(1);
    expect(warn).not.toHaveBeenCalledWith("[mobile] Platform push device update unavailable", "register", expect.anything());

    await jest.advanceTimersByTimeAsync(10_000);
    expect(platformCalls()[0].signal?.aborted).toBe(true);
    expect(warn).toHaveBeenCalledWith("[mobile] Platform push device update unavailable", "register", "AbortError");

    // A call that timed out does not block the next registration.
    platform = async () => jsonResponse({ id: "8d6c3f7e-2b1a-4c5d-9e8f-0a1b2c3d4e5f" });
    await expect(syncPushRegistration(SESSION)).resolves.toBe("registered");
    await jest.advanceTimersByTimeAsync(0);
    expect(platformCalls()).toHaveLength(2);
  });
});

describe("removing the phone from the platform", () => {
  it("removes it only when the last computer with push on turns it off", async () => {
    storeComputers(ALICE, BOB);

    await disablePushNotifications(SESSION);
    await settle();
    expect(platformCalls()).toHaveLength(0);

    await disablePushNotifications({ ...SESSION, gatewayUrl: BOB });
    await waitFor(() => expect(platformCalls()).toHaveLength(1));
    expect(platformCalls()[0]).toMatchObject({
      method: "DELETE", headers: expect.objectContaining({ Authorization: "Bearer clerk-a" }), body: { token: TOKEN },
    });
  });

  it.each([
    ["has computers with push on", () => storeComputers(ALICE, BOB)],
    ["has no computer with push on", () => undefined],
  ])("removes it on sign-out before Clerk signs out, when the phone %s", async (_case, arrange) => {
    arrange();
    const signOut = jest.fn(async () => {
      expect(platformCalls()).toEqual([expect.objectContaining({ method: "DELETE", body: { token: TOKEN } })]);
    });

    await signOutWithNotifications({ ownerId: OWNER, getToken: async () => "clerk-a", signOut });

    expect(signOut).toHaveBeenCalledTimes(1);
    expect(platformCalls()[0].headers).toMatchObject({ Authorization: "Bearer clerk-a" });
  });

  it("leaves the platform alone when a self-hosted computer signs out", async () => {
    stored[SCOPE_KEY] = JSON.stringify({ ownerId: "self-hosted", gatewayUrl: SELF_HOSTED.gatewayUrl, knownRuntimes: [] });
    const signOut = jest.fn(async () => undefined);

    await signOutWithNotifications({ ownerId: null, getToken: async () => null, signOut });

    expect(signOut).toHaveBeenCalledTimes(1);
    expect(platformCalls()).toHaveLength(0);
  });
});

describe("one platform call at a time", () => {
  it("sends one registration while one is in flight, and removes the phone only after it settles", async () => {
    const pending = deferred<Response>();
    platform = async (init) => init?.method === "POST" ? pending.promise : jsonResponse(null, { status: 204 });

    await expect(syncPushRegistration(SESSION)).resolves.toBe("registered");
    await expect(syncPushRegistration(SESSION)).resolves.toBe("registered");
    await settle();
    expect(platformCalls().map(({ method }) => method)).toEqual(["POST"]);

    const signOut = jest.fn(async () => undefined);
    const signingOut = signOutWithNotifications({ ownerId: OWNER, getToken: async () => "clerk-a", signOut });
    await settle();
    expect(platformCalls().map(({ method }) => method)).toEqual(["POST"]);
    expect(signOut).not.toHaveBeenCalled();

    pending.resolve(jsonResponse({ id: "8d6c3f7e-2b1a-4c5d-9e8f-0a1b2c3d4e5f" }));
    await signingOut;

    expect(platformCalls().map(({ method }) => method)).toEqual(["POST", "DELETE"]);
    expect(signOut).toHaveBeenCalledTimes(1);
  });

  it("does not register a phone whose sign-out began while its computer refresh was in flight", async () => {
    const refresh = deferred<Response>();
    gatewayRefresh = () => refresh.promise;
    platform = async () => jsonResponse(null, { status: 204 });

    const syncing = syncPushRegistration(SESSION);
    await waitFor(() => expect(gatewayCalls()).toEqual([expect.objectContaining({ body: expect.objectContaining({ mode: "refresh" }) })]));
    const signingOut = signOutWithNotifications({ ownerId: OWNER, getToken: async () => "clerk-a", signOut: async () => undefined });
    refresh.resolve(jsonResponse({ ok: true, registered: true }));
    await syncing;
    await signingOut;
    await settle();

    expect(platformCalls().map(({ method }) => method)).toEqual(["DELETE"]);
  });
});

describe("platform origin", () => {
  it("uses the hosted origin in release bundles, whatever the development setting says", () => {
    expect(resolvePlatformApiOrigin(false, "http://localhost:9102")).toBe("https://app.matrix-os.com");
    expect(resolvePlatformApiOrigin(true, undefined)).toBe("https://app.matrix-os.com");
  });

  it("lets a development bundle use a platform on this machine only", () => {
    expect(resolvePlatformApiOrigin(true, "http://localhost:9102")).toBe("http://localhost:9102");
    expect(resolvePlatformApiOrigin(true, "http://127.0.0.1:9102")).toBe("http://127.0.0.1:9102");
    for (const elsewhere of [
      "http://192.168.1.5:9102", "https://example.com", "http://localhost:9102/api", "http://user:pass@localhost:9102",
      "http://localhost.example.com:9102",
    ]) {
      expect(resolvePlatformApiOrigin(true, elsewhere)).toBe("https://app.matrix-os.com");
    }
  });
});
