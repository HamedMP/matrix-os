import { afterEach, describe, expect, it, vi } from "vitest";
import {
  requestDeviceCode,
  pollForToken,
  desktopClientMetadata,
  DeviceFlowError,
  DEVICE_CLIENT_ID,
  DEVICE_REDIRECT_URI,
} from "@desktop/main/auth/device-auth";
import { AuthService } from "@desktop/main/auth/auth-service";
import { DeviceClientMetadataSchema } from "@matrix-os/contracts/lifecycle";

function jsonResponse(status: number, body: unknown): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json" },
  });
}

describe("requestDeviceCode", () => {
  it("posts clientId and parses the device code payload", async () => {
    const fetchFn = vi.fn().mockResolvedValue(
      jsonResponse(200, {
        deviceCode: "dc1",
        userCode: "ABCD-1234",
        verificationUri: "https://app.matrix-os.com/activate",
        expiresIn: 600,
        interval: 5,
      }),
    );
    const result = await requestDeviceCode({
      fetchFn,
      baseUrl: "https://app.matrix-os.com",
    });
    expect(result.userCode).toBe("ABCD-1234");
    const [url, init] = fetchFn.mock.calls[0]!;
    expect(url).toBe("https://app.matrix-os.com/api/auth/device/code");
    const body = JSON.parse((init as RequestInit).body as string);
    expect(body.clientId).toBe(DEVICE_CLIENT_ID);
    expect(body.redirectUri).toBe(DEVICE_REDIRECT_URI);
    expect(body).toMatchObject({
      clientId: "matrix-os-desktop",
      redirectUri: "matrixos://auth?status=approved",
    });
    expect((init as RequestInit).signal).toBeInstanceOf(AbortSignal);
  });

  it("maps failures to typed errors", async () => {
    const fetchFn = vi.fn().mockResolvedValue(jsonResponse(500, {}));
    await expect(
      requestDeviceCode({ fetchFn, baseUrl: "https://app.matrix-os.com" }),
    ).rejects.toMatchObject({ category: "server" });
  });

  // Spec 2792 LC-2 (Codex review P1): the approval page said nothing about an
  // Electron Desktop sign-in, because the app sent no client metadata.
  it("names Electron Desktop and this computer in the bounded client metadata the platform accepts", async () => {
    const fetchFn = vi.fn().mockResolvedValue(
      jsonResponse(200, { deviceCode: "dc1", userCode: "ABCD-1234", verificationUri: "https://app.matrix-os.com/activate", expiresIn: 600, interval: 5 }),
    );
    await requestDeviceCode({ fetchFn, baseUrl: "https://app.matrix-os.com", hostName: "ava-mbp.local" });
    const body = JSON.parse((fetchFn.mock.calls[0]![1] as RequestInit).body as string);
    expect(body.client).toEqual({ kind: "electron_desktop", label: "Matrix OS", hostLabel: "ava-mbp.local" });
    expect(DeviceClientMetadataSchema.safeParse(body.client).success).toBe(true);
  });

  it("sanitizes and bounds the computer name, and leaves it out when nothing usable remains", () => {
    const hostile = desktopClientMetadata(`<img src=x onerror=1>${"é".repeat(200)}`);
    expect(DeviceClientMetadataSchema.safeParse(hostile).success).toBe(true);
    expect(hostile.hostLabel!.length).toBeLessThanOrEqual(64);
    expect(hostile.hostLabel).not.toMatch(/[<>="]/);
    expect(desktopClientMetadata("<>\"'")).toEqual({ kind: "electron_desktop", label: "Matrix OS" });
    expect(DeviceClientMetadataSchema.safeParse(desktopClientMetadata()).success).toBe(true);
  });
});

describe("pollForToken", () => {
  afterEach(() => { vi.restoreAllMocks(); vi.useRealTimers(); });

  function timedResponse(delayMs: number) {
    vi.useFakeTimers();
    // Model the native AbortSignal deadline with the same deterministic clock
    // as delayed HTTP completion, instead of inspecting a configured number.
    vi.spyOn(AbortSignal, "timeout").mockImplementation((ms) => {
      const controller = new AbortController();
      setTimeout(() => controller.abort(new DOMException("timed out", "TimeoutError")), ms);
      return controller.signal;
    });
    return vi.fn((_url: string, init?: RequestInit) => new Promise<Response>((resolve, reject) => {
      const abort = () => { clearTimeout(timer); reject(init?.signal?.reason); };
      const timer = setTimeout(() => {
        init?.signal?.removeEventListener("abort", abort);
        resolve(jsonResponse(200, { accessToken: "tok", expiresAt: 1, userId: "u", handle: "h" }));
      }, delayMs);
      init?.signal?.addEventListener("abort", abort, { once: true });
    }));
  }

  it("waits for bounded token issuance plus network latency without re-polling a consumed code", async () => {
    const fetchFn = timedResponse(35_000);
    const result = pollForToken({ ...base, fetchFn, intervalSeconds: 5, expiresInSeconds: 600, sleep: async () => {} });
    const outcome = result.then(value => ({ value }), error => ({ error }));
    await vi.advanceTimersByTimeAsync(35_000);
    expect(await outcome).toMatchObject({ value: { accessToken: "tok" } });
    expect(fetchFn).toHaveBeenCalledTimes(1);
  });

  it("bounds a stalled issuance request and never retries an ambiguous transport failure", async () => {
    const fetchFn = timedResponse(60_000);
    const result = pollForToken({ ...base, fetchFn, intervalSeconds: 5, expiresInSeconds: 600, sleep: async () => {} });
    const outcome = result.then(value => ({ value }), error => ({ error }));
    await vi.advanceTimersByTimeAsync(45_000);
    expect(await outcome).toMatchObject({ error: { category: "timeout" } });
    expect(fetchFn).toHaveBeenCalledTimes(1);
  });

  it("does not authorize beyond the remaining device code lifetime", async () => {
    const fetchFn = timedResponse(35_000);
    const result = pollForToken({ ...base, fetchFn, intervalSeconds: 5, expiresInSeconds: 20, sleep: async () => {} });
    const outcome = result.then(value => ({ value }), error => ({ error }));
    await vi.advanceTimersByTimeAsync(20_000);
    expect(await outcome).toMatchObject({ error: { code: "expired" } });
    expect(fetchFn).toHaveBeenCalledTimes(1);
  });

  const base = { baseUrl: "https://app.matrix-os.com", deviceCode: "dc1" };

  it("polls at the given interval until authorized", async () => {
    const fetchFn = vi
      .fn()
      .mockResolvedValueOnce(jsonResponse(428, { error: "authorization_pending" }))
      .mockResolvedValueOnce(jsonResponse(428, { error: "authorization_pending" }))
      .mockResolvedValueOnce(
        jsonResponse(200, { accessToken: "tok", expiresAt: 1750000000000, userId: "u1", handle: "neo" }),
      );
    const sleeps: number[] = [];
    const result = await pollForToken({
      ...base,
      fetchFn,
      intervalSeconds: 5,
      expiresInSeconds: 600,
      sleep: async (ms) => {
        sleeps.push(ms);
      },
    });
    expect(result.accessToken).toBe("tok");
    expect(result.handle).toBe("neo");
    expect(sleeps).toEqual([5000, 5000]);
  });

  it("parses the optional display profile when present", async () => {
    const fetchFn = vi.fn().mockResolvedValueOnce(
      jsonResponse(200, {
        accessToken: "tok",
        expiresAt: 1,
        userId: "u1",
        handle: "neo",
        runtimeSlot: "review",
        displayName: "Thomas Anderson",
        imageUrl: "https://img.clerk.com/neo.png",
        email: "neo@matrix-os.com",
      }),
    );
    const result = await pollForToken({ ...base, fetchFn, intervalSeconds: 5, expiresInSeconds: 600, sleep: async () => {} });
    expect(result.displayName).toBe("Thomas Anderson");
    expect(result.imageUrl).toBe("https://img.clerk.com/neo.png");
    expect(result.email).toBe("neo@matrix-os.com");
    expect(result.runtimeSlot).toBe("review");
  });

  it("ignores a non-string display profile and still returns the token", async () => {
    const fetchFn = vi.fn().mockResolvedValueOnce(
      jsonResponse(200, {
        accessToken: "tok",
        expiresAt: 1,
        userId: "u1",
        handle: "neo",
        displayName: 42,
        imageUrl: { not: "a string" },
      }),
    );
    const result = await pollForToken({ ...base, fetchFn, intervalSeconds: 5, expiresInSeconds: 600, sleep: async () => {} });
    expect(result.accessToken).toBe("tok");
    expect(result.displayName).toBeUndefined();
    expect(result.imageUrl).toBeUndefined();
  });

  it("adds 5 seconds to the interval on 429 slow_down", async () => {
    const fetchFn = vi
      .fn()
      .mockResolvedValueOnce(jsonResponse(429, { error: "slow_down" }))
      .mockResolvedValueOnce(jsonResponse(428, { error: "authorization_pending" }))
      .mockResolvedValueOnce(
        jsonResponse(200, { accessToken: "tok", expiresAt: 1, userId: "u", handle: "h" }),
      );
    const sleeps: number[] = [];
    await pollForToken({
      ...base,
      fetchFn,
      intervalSeconds: 5,
      expiresInSeconds: 600,
      sleep: async (ms) => {
        sleeps.push(ms);
      },
    });
    expect(sleeps).toEqual([10000, 10000]);
  });

  it("throws expired on 410", async () => {
    const fetchFn = vi.fn().mockResolvedValue(jsonResponse(410, { error: "expired_token" }));
    await expect(
      pollForToken({ ...base, fetchFn, intervalSeconds: 5, expiresInSeconds: 600, sleep: async () => {} }),
    ).rejects.toMatchObject({ code: "expired" });
  });

  // Codex review P1: Deny reached Electron as a generic HTTP 400 failure.
  it("ends with a denied outcome when the owner presses Deny, and polls no further", async () => {
    const fetchFn = vi.fn().mockResolvedValue(jsonResponse(400, { error: "access_denied" }));
    const sleep = vi.fn(async () => {});
    const outcome = pollForToken({ ...base, fetchFn, intervalSeconds: 5, expiresInSeconds: 600, sleep });
    await expect(outcome).rejects.toBeInstanceOf(DeviceFlowError);
    await expect(outcome).rejects.toMatchObject({ code: "denied", message: "Sign-in was denied." });
    expect(fetchFn).toHaveBeenCalledTimes(1);
    expect(sleep).not.toHaveBeenCalled();
  });

  it("keeps any other 400 a request failure, not a denial", async () => {
    for (const response of [jsonResponse(400, { error: "invalid_request" }), new Response("not json", { status: 400 })]) {
      const fetchFn = vi.fn().mockResolvedValue(response);
      const outcome = pollForToken({ ...base, fetchFn, intervalSeconds: 5, expiresInSeconds: 600, sleep: async () => {} });
      await expect(outcome).rejects.not.toBeInstanceOf(DeviceFlowError);
      await expect(outcome).rejects.toHaveProperty("category");
    }
  });

  it("reports the denial to the sign-in screen as a finished request with reason denied", async () => {
    const fetchFn = vi.fn(async (url: string) => url.endsWith("/device/code")
      ? jsonResponse(200, { deviceCode: "dc1", userCode: "ABCD-1234", verificationUri: "https://app.matrix-os.com/auth/device", expiresIn: 600, interval: 1 })
      : jsonResponse(400, { error: "access_denied" }));
    const store = { load: vi.fn(async () => null), save: vi.fn(async () => undefined), clear: vi.fn(async () => undefined) };
    const auth = new AuthService({
      credentialStore: store, platformHost: "https://app.matrix-os.com", runtimeSelectionOrigin: "https://app.matrix-os.com",
      loadProfile: async () => null, saveProfile: vi.fn(async () => undefined), clearProfile: vi.fn(async () => undefined),
      onAuthChanged: vi.fn(), fetchFn,
    });
    await auth.init();
    await auth.startDeviceFlow("sign-in");
    for (let turn = 0; turn < 8; turn += 1) await new Promise((resolve) => setTimeout(resolve, 0));
    expect(auth.poll()).toEqual({ status: "expired", reason: "denied" });
    expect(store.save).not.toHaveBeenCalled();
    // A new attempt starts clean.
    fetchFn.mockImplementation(async (url: string) => url.endsWith("/device/code")
      ? jsonResponse(200, { deviceCode: "dc2", userCode: "WXYZ-1234", verificationUri: "https://app.matrix-os.com/auth/device", expiresIn: 600, interval: 1 })
      : jsonResponse(428, { error: "authorization_pending" }));
    await auth.startDeviceFlow("sign-in");
    expect(auth.poll()).toEqual({ status: "pending" });
    await auth.signOut?.();
  });

  it("gives up when the device code lifetime is exhausted", async () => {
    const fetchFn = vi.fn().mockResolvedValue(jsonResponse(428, { error: "authorization_pending" }));
    let now = 0;
    await expect(
      pollForToken({
        ...base,
        fetchFn,
        intervalSeconds: 5,
        expiresInSeconds: 12,
        sleep: async (ms) => {
          now += ms;
        },
        clock: () => now,
      }),
    ).rejects.toMatchObject({ code: "expired" });
    expect(fetchFn.mock.calls.length).toBeLessThan(10);
  });

  it("maps 401 to unauthorized", async () => {
    const fetchFn = vi.fn().mockResolvedValue(jsonResponse(401, {}));
    await expect(
      pollForToken({ ...base, fetchFn, intervalSeconds: 5, expiresInSeconds: 600, sleep: async () => {} }),
    ).rejects.toMatchObject({ category: "unauthorized" });
  });
});
