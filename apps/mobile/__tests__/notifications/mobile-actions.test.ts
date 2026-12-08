import { createHmac, createHash } from "node:crypto";

import { mobileActionProofMessage } from "@matrix-os/contracts/mobile";

import {
  DEVICE_SECRET_KEY,
  deviceProof,
  mobileActionUrl,
  outcomeNotice,
  parsePushAction,
  submitPushAction,
} from "../../lib/notifications/mobile-actions";

const mockStore = new Map<string, string>();
jest.mock("expo-crypto", () => ({ getRandomValues: (array: Uint8Array) => require("node:crypto").getRandomValues(array) }));

const SECRET = Buffer.alloc(32, 9);
const TOKEN = "A".repeat(43);

describe("push actions on the phone (MB-I7)", () => {
  beforeEach(() => {
    mockStore.clear();
    const secureStore = jest.requireMock("expo-secure-store");
    secureStore.getItemAsync.mockImplementation(async (key: string) => mockStore.get(key) ?? null);
    secureStore.setItemAsync.mockImplementation(async (key: string, value: string) => { mockStore.set(key, value); });
  });

  it("computes the same proof as the gateway's node:crypto HMAC", () => {
    const tokenHash = createHash("sha256").update(TOKEN).digest("hex");
    const expected = createHmac("sha256", SECRET).update(mobileActionProofMessage(tokenHash, "approve", "id-1", 42)).digest("base64url");
    expect(deviceProof(SECRET.toString("base64url"), TOKEN, "approve", "id-1", 42)).toBe(expected);
  });

  it("reads only a well-formed action block with its computer", () => {
    const action = { v: 1, approvalId: "apr_1", revision: 2, actionToken: TOKEN, diffLines: 3 };
    expect(parsePushAction({ v: 1, notificationId: "n", handle: "alice", runtimeSlot: "mac", mobileAction: action })).toEqual({ handle: "alice", runtimeSlot: "mac", action });
    expect(parsePushAction({ handle: "alice", mobileAction: { ...action, actionToken: "short" } })).toBeNull();
    expect(parsePushAction({ handle: "../etc", mobileAction: action })).toBeNull();
    expect(parsePushAction(null)).toBeNull();
  });

  it("posts to the computer's /vm path with the proof and maps the result", async () => {
    mockStore.set(DEVICE_SECRET_KEY, SECRET.toString("base64url"));
    const fetchImpl = jest.fn(async () => new Response(JSON.stringify({ result: "applied" }), { status: 200 }));
    const data = { handle: "alice", runtimeSlot: "mac", action: { v: 1 as const, approvalId: "a", revision: 1, actionToken: TOKEN, diffLines: 1 } };
    await expect(submitPushAction(data, "approve", { fetchImpl: fetchImpl as unknown as typeof fetch, now: () => 7 })).resolves.toEqual({ result: "applied" });
    const [url, init] = fetchImpl.mock.calls[0] as unknown as [string, RequestInit];
    expect(url).toBe("https://app.matrix-os.com/vm/alice/api/mobile/actions?runtime=mac");
    const body = JSON.parse(String(init.body));
    expect(body.proof).toBe(deviceProof(SECRET.toString("base64url"), TOKEN, "approve", body.clientRequestId, 7));
    expect((init.headers as Record<string, string>).Authorization).toBeUndefined();
  });

  it("turns any failure into the local notice, never a crash", async () => {
    const data = { handle: "alice", runtimeSlot: null, action: { v: 1 as const, approvalId: "a", revision: 1, actionToken: TOKEN, diffLines: 1 } };
    await expect(submitPushAction(data, "deny")).resolves.toEqual({ result: "failed" });
    mockStore.set(DEVICE_SECRET_KEY, SECRET.toString("base64url"));
    const failing = jest.fn(async () => new Response("{}", { status: 503 }));
    await expect(submitPushAction(data, "deny", { fetchImpl: failing as unknown as typeof fetch })).resolves.toEqual({ result: "failed" });
    expect(outcomeNotice({ result: "failed" })).toBe("Couldn't apply. Open Matrix.");
    expect(outcomeNotice({ result: "applied" })).toBeNull();
    // A reopened approval is never reported as answered (Codex run 4 P1-4).
    expect(outcomeNotice({ result: "changed" })).toBe("This request changed. Open the Inbox to look again.");
    expect(outcomeNotice({ result: "already_decided", decision: "deny" })).toBe("Already answered elsewhere · Denied");
    expect(mobileActionUrl("alice", "primary")).toBe("https://app.matrix-os.com/vm/alice/api/mobile/actions");
  });
});

import { parseNotificationAlert } from "../../lib/notifications/wire";

describe("decorated pushes still route on a default tap", () => {
  it("parses an alert that carries the mobileAction block", () => {
    const alert = {
      v: 1, notificationId: "11111111-2222-4333-8444-555555555555", handle: "alice", runtimeSlot: "primary",
      target: { type: "chat", chatId: "chat_attention" },
      mobileAction: { v: 1, approvalId: "apr_1", revision: 1, actionToken: "A".repeat(43), diffLines: 3 },
    };
    expect(parseNotificationAlert(alert)).toMatchObject({ notificationId: alert.notificationId });
    expect(parseNotificationAlert({ ...alert, mobileAction: { bogus: true } })).toBeNull();
  });
});

describe("push actions answer with the app closed (Greptile #4133)", () => {
  const action = { v: 1 as const, approvalId: "apr_1", revision: 2, actionToken: TOKEN, diffLines: 3 };
  const response = (actionIdentifier: string, id = "n-1") => ({
    actionIdentifier,
    notification: { request: { identifier: id, content: { data: { v: 1, notificationId: "n", handle: "alice", runtimeSlot: "primary", mobileAction: action } } } },
  });

  beforeEach(() => {
    mockStore.clear();
    const secureStore = jest.requireMock("expo-secure-store");
    secureStore.getItemAsync.mockImplementation(async (key: string) => mockStore.get(key) ?? null);
    mockStore.set(DEVICE_SECRET_KEY, SECRET.toString("base64url"));
  });

  it("answers an Approve response once, and asks to open the app for Open in Matrix", async () => {
    const { answerPushAction } = require("../../lib/notifications/mobile-actions");
    const fetchImpl = jest.fn(async () => new Response(JSON.stringify({ result: "applied" }), { status: 200 }));
    await expect(answerPushAction(response("approve", "n-approve"), { fetchImpl })).resolves.toBe("submitted");
    await expect(answerPushAction(response("approve", "n-approve"), { fetchImpl })).resolves.toBe("skipped");
    expect(fetchImpl).toHaveBeenCalledTimes(1);
    await expect(answerPushAction(response("open", "n-open"), { fetchImpl })).resolves.toBe("open");
    await expect(answerPushAction(response("expo.modules.notifications.actions.DEFAULT", "n-tap"), { fetchImpl })).resolves.toBe("skipped");
  });

  it("defines a background task that submits an action response when no screen is mounted", async () => {
    const taskManager = jest.requireMock("expo-task-manager");
    const notifications = jest.requireMock("expo-notifications");
    expect(notifications.BackgroundNotificationTaskResult).toEqual({ NewData: 1, NoData: 2, Failed: 3 });
    const fetchSpy = jest.spyOn(globalThis, "fetch").mockImplementation(async () => new Response(JSON.stringify({ result: "applied" }), { status: 200 }));
    const { MOBILE_ACTION_TASK_NAME } = require("../../lib/notifications/mobile-actions");
    require("../../lib/notifications/push-action-task");
    const call = taskManager.defineTask.mock.calls.find((args: unknown[]) => args[0] === MOBILE_ACTION_TASK_NAME);
    expect(call).toBeDefined();
    const task = call[1] as (input: { data: unknown; error: unknown }) => Promise<number>;
    await expect(task({ data: response("deny", "n-bg"), error: null })).resolves.toBe(1);
    expect(fetchSpy).toHaveBeenCalledTimes(1);
    await expect(task({ data: { notification: null, data: {} }, error: null })).resolves.toBe(2);
    fetchSpy.mockRestore();
  });
});

describe("push actions only where the unlock check holds (Codex P0)", () => {
  it("offers Approve/Deny only on iOS; Android gets plain pushes", () => {
    const { appCapabilities } = require("../../lib/notifications/mobile-actions");
    expect(appCapabilities("ios")).toEqual(["actions_v1"]);
    expect(appCapabilities("android")).toEqual([]);
  });

  it("opens the app for Approve and Deny, so the answer is sent even from a closed app", async () => {
    const notifications = jest.requireMock("expo-notifications");
    notifications.setNotificationCategoryAsync.mockClear();
    const { ensureMobileActionCategory } = require("../../lib/notifications/mobile-actions");
    await ensureMobileActionCategory();
    const actions = notifications.setNotificationCategoryAsync.mock.calls[0][1] as { identifier: string; options: { opensAppToForeground: boolean; isAuthenticationRequired?: boolean } }[];
    for (const id of ["approve", "deny"]) {
      const action = actions.find((entry) => entry.identifier === id)!;
      expect(action.options).toMatchObject({ opensAppToForeground: true, isAuthenticationRequired: true });
    }
  });

  it("never signs Approve or Deny on Android, even for an older notification (Codex run 2 P0)", async () => {
    mockStore.set(DEVICE_SECRET_KEY, SECRET.toString("base64url"));
    const { answerPushAction } = require("../../lib/notifications/mobile-actions");
    const fetchImpl = jest.fn(async () => new Response(JSON.stringify({ result: "applied" }), { status: 200 }));
    const action = { v: 1, approvalId: "apr_1", revision: 2, actionToken: TOKEN, diffLines: 3 };
    const response = { actionIdentifier: "approve", notification: { request: { identifier: "n-android", content: { data: { v: 1, notificationId: "n", handle: "alice", runtimeSlot: "primary", mobileAction: action } } } } };
    await expect(answerPushAction(response, { fetchImpl, os: "android" })).resolves.toBe("open");
    expect(fetchImpl).not.toHaveBeenCalled();
  });
});

describe("the device secret never outlives sign-out (Greptile #4133)", () => {
  beforeEach(() => {
    mockStore.clear();
    const secureStore = jest.requireMock("expo-secure-store");
    secureStore.getItemAsync.mockImplementation(async (key: string) => mockStore.get(key) ?? null);
    secureStore.setItemAsync.mockImplementation(async (key: string, value: string) => { mockStore.set(key, value); });
    mockStore.set("matrix_os_expo_push_token", "ExponentPushToken[x]");
  });

  it("creates no secret when no Clerk token is left", async () => {
    const { registerMobileCapabilities } = require("../../lib/notifications/mobile-actions");
    const fetchImpl = jest.fn();
    await expect(registerMobileCapabilities({ gatewayUrl: "https://app.matrix-os.com/vm/alice", clerkToken: async () => null, fetchImpl })).resolves.toBe(false);
    expect(mockStore.has(DEVICE_SECRET_KEY)).toBe(false);
    expect(fetchImpl).not.toHaveBeenCalled();
  });

  it("creates no secret when sign-out started while the token was read", async () => {
    const { registerMobileCapabilities } = require("../../lib/notifications/mobile-actions");
    let current = true;
    const fetchImpl = jest.fn();
    const clerkToken = async () => { current = false; return "clerk"; };
    await expect(registerMobileCapabilities({ gatewayUrl: "https://app.matrix-os.com/vm/alice", clerkToken, fetchImpl, isCurrent: () => current })).resolves.toBe(false);
    expect(mockStore.has(DEVICE_SECRET_KEY)).toBe(false);
    expect(fetchImpl).not.toHaveBeenCalled();
  });
});

describe("a registration racing sign-out (Greptile #4133)", () => {
  beforeEach(() => {
    mockStore.clear();
    const secureStore = jest.requireMock("expo-secure-store");
    secureStore.getItemAsync.mockImplementation(async (key: string) => mockStore.get(key) ?? null);
    secureStore.setItemAsync.mockImplementation(async (key: string, value: string) => { mockStore.set(key, value); });
    secureStore.deleteItemAsync.mockImplementation(async (key: string) => { mockStore.delete(key); });
    mockStore.set("matrix_os_expo_push_token", "ExponentPushToken[x]");
  });

  it("never writes the secret back when sign-out clears it while the registration is in flight", async () => {
    const { clearDeviceSecret, registerMobileCapabilities } = require("../../lib/notifications/mobile-actions");
    const fetchImpl = jest.fn(async () => new Response("{}", { status: 200 }));
    // Sign-out clears the secret while the Clerk token is read; the caller's own check has not noticed yet.
    const clerkToken = async () => { await clearDeviceSecret(); return "clerk"; };
    await expect(registerMobileCapabilities({ gatewayUrl: "https://app.matrix-os.com/vm/alice", clerkToken, fetchImpl })).resolves.toBe(false);
    expect(mockStore.has(DEVICE_SECRET_KEY)).toBe(false);
    expect(fetchImpl).not.toHaveBeenCalled();
  });

  it("removes a secret it wrote when sign-out cleared it during the write", async () => {
    const { clearDeviceSecret, ensureDeviceSecret } = require("../../lib/notifications/mobile-actions");
    const secureStore = jest.requireMock("expo-secure-store");
    secureStore.setItemAsync.mockImplementationOnce(async (key: string, value: string) => { await clearDeviceSecret(); mockStore.set(key, value); });
    await expect(ensureDeviceSecret()).resolves.toBeNull();
    expect(mockStore.has(DEVICE_SECRET_KEY)).toBe(false);
  });
});

describe("a push button that failed can be pressed again (Greptile #4133)", () => {
  beforeEach(() => {
    mockStore.clear();
    const secureStore = jest.requireMock("expo-secure-store");
    secureStore.getItemAsync.mockImplementation(async (key: string) => mockStore.get(key) ?? null);
    mockStore.set(DEVICE_SECRET_KEY, SECRET.toString("base64url"));
  });

  it("sends again after an offline or 503 failure, but not after a delivered answer", async () => {
    const { answerPushAction } = require("../../lib/notifications/mobile-actions");
    const action = { v: 1 as const, approvalId: "apr_r", revision: 2, actionToken: TOKEN, diffLines: 3 };
    const response = { actionIdentifier: "approve", notification: { request: { identifier: "n-retry", content: { data: { v: 1, notificationId: "n", handle: "alice", runtimeSlot: "primary", mobileAction: action } } } } };
    const fetchImpl = jest.fn(async () => new Response("{}", { status: 503 }));
    await answerPushAction(response, { fetchImpl, os: "ios" });
    fetchImpl.mockImplementation(async () => new Response(JSON.stringify({ result: "applied" }), { status: 200 }));
    await expect(answerPushAction(response, { fetchImpl, os: "ios" })).resolves.toBe("submitted");
    expect(fetchImpl).toHaveBeenCalledTimes(2);
    await expect(answerPushAction(response, { fetchImpl, os: "ios" })).resolves.toBe("skipped");
    expect(fetchImpl).toHaveBeenCalledTimes(2);
  });

  it("opens the Inbox and stays retryable when a failed answer cannot even post its notice (Codex run 4 P1-2)", async () => {
    const { answerPushAction } = require("../../lib/notifications/mobile-actions");
    const notifications = jest.requireMock("expo-notifications");
    notifications.scheduleNotificationAsync.mockRejectedValueOnce(new Error("unavailable"));
    const action = { v: 1 as const, approvalId: "apr_n", revision: 2, actionToken: TOKEN, diffLines: 3 };
    const response = { actionIdentifier: "deny", notification: { request: { identifier: "n-notice", content: { data: { v: 1, notificationId: "n", handle: "alice", runtimeSlot: "primary", mobileAction: action } } } } };
    const fetchImpl = jest.fn(async () => new Response("{}", { status: 503 }));
    await expect(answerPushAction(response, { fetchImpl, os: "ios" })).resolves.toBe("open");
    await answerPushAction(response, { fetchImpl, os: "ios" });
    expect(fetchImpl).toHaveBeenCalledTimes(2);
  });
});
