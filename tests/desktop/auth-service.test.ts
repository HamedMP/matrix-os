import { describe, expect, it, vi } from "vitest";
import { AuthService, type AuthStatus, type ConnectionProfile, RuntimeTokenRateLimitedError } from "@desktop/main/auth/auth-service";
import type { CredentialStore, StoredCredential } from "@desktop/main/auth/credential-store";

const HOUR_MS = 3_600_000;

it("keeps the main-owned authenticated profile authority when operator config differs", async () => {
  const auth = new AuthService({
    credentialStore: makeCredentialStore({ accessToken: "synthetic",
      userId: "user-owner", handle: "owner", expiresAt: Date.now() + HOUR_MS }).store,
    platformHost: "https://messaging-stage.example.com",
    runtimeSelectionOrigin: "https://messaging-stage.example.com",
    loadProfile: async () => ({ handle: "owner", userId: "user-owner", platformHost: "https://app.matrix-os.com", runtimeSlot: "review" }),
    saveProfile: async () => {}, clearProfile: async () => {}, onAuthChanged: () => {},
  });
  await auth.init();
  expect(auth.getStatus()).toMatchObject({ signedIn: true, platformHost: "https://app.matrix-os.com", runtimeSlot: "review" });
});

function makeCredentialStore(
  initial: StoredCredential | null = null,
  beforeSave?: (credential: StoredCredential) => Promise<void>,
) {
  let stored = initial;
  const store: CredentialStore = {
    save: vi.fn(async (credential: StoredCredential) => {
      if (beforeSave) await beforeSave(credential);
      stored = credential;
    }),
    load: vi.fn(async () => stored),
    clear: vi.fn(async () => {
      stored = null;
    }),
  };
  return { store, peek: () => stored };
}

function makeService(opts: {
  credential?: StoredCredential | null;
  profile?: ConnectionProfile | null;
  now?: number | (() => number);
  fetchFn?: (input: string, init?: RequestInit) => Promise<Response>;
  saveProfile?: (profile: ConnectionProfile) => Promise<void>;
  beforeSaveCredential?: (credential: StoredCredential) => Promise<void>;
  onSessionRejected?: () => void;
}) {
  const { store, peek } = makeCredentialStore(opts.credential ?? null, opts.beforeSaveCredential);
  let profile = opts.profile ?? null;
  const changes: AuthStatus[] = [];
  const { now } = opts;
  const auth = new AuthService({
    credentialStore: store,
    platformHost: "https://app.matrix-os.com",
    runtimeSelectionOrigin: "https://api.matrix-os.com",
    ...(opts.fetchFn ? { fetchFn: opts.fetchFn } : {}),
    ...(now === undefined ? {} : { now: () => (typeof now === "function" ? now() : now) }),
    loadProfile: async () => profile,
    saveProfile: async (nextProfile) => {
      if (opts.saveProfile) await opts.saveProfile(nextProfile);
      profile = nextProfile;
    },
    clearProfile: async () => {
      profile = null;
    },
    onAuthChanged: (status) => changes.push(status),
    ...(opts.onSessionRejected ? { onSessionRejected: opts.onSessionRejected } : {}),
  });
  return { auth, store, changes, getProfile: () => profile, peekCredential: peek };
}

function deferred<T = void>() {
  let resolve!: (value: T) => void;
  let reject!: (err: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json" },
  });
}

async function flushAuthFlow(): Promise<void> {
  await Promise.resolve();
  await Promise.resolve();
  await Promise.resolve();
  await new Promise((resolve) => setTimeout(resolve, 0));
}

const VALID: StoredCredential = {
  accessToken: "tok",
  expiresAt: 10_000 + HOUR_MS,
  userId: "user-1",
  handle: "neo",
};

const PROFILE: ConnectionProfile = {
  handle: "neo",
  userId: "user-1",
  platformHost: "https://app.matrix-os.com",
  runtimeSlot: "primary",
  displayName: "Thomas Anderson",
  email: "neo@matrix-os.com",
};

describe("AuthService token expiry", () => {
  it("reports signed-in and returns the token while the credential is valid", async () => {
    const { auth } = makeService({ credential: VALID, profile: PROFILE, now: 10_000 });
    await auth.init();
    expect(auth.getStatus().signedIn).toBe(true);
    expect(auth.getStatus().displayName).toBe("Thomas Anderson");
    expect(auth.getStatus().userId).toBe("user-1");
    expect(auth.getStatus().email).toBe("neo@matrix-os.com");
    expect(auth.getToken()).toBe("tok");
  });

  it("does not expose stale profile identity for a different credential owner", async () => {
    const { auth } = makeService({
      credential: VALID,
      profile: {
        ...PROFILE,
        handle: "previous-owner",
        userId: "user-previous",
        displayName: "Previous Owner",
        email: "previous@example.com",
      },
      now: 10_000,
    });

    await auth.init();

    expect(auth.getStatus()).toMatchObject({
      signedIn: true,
      handle: "neo",
      userId: "user-1",
    });
    expect(auth.getStatus().displayName).toBeUndefined();
    expect(auth.getStatus().email).toBeUndefined();
  });

  it("does not throw when expired credential cleanup fails during init", async () => {
    const { auth, store, getProfile } = makeService({
      credential: { ...VALID, expiresAt: 9_000 },
      profile: PROFILE,
      now: 10_000,
    });
    vi.mocked(store.clear).mockRejectedValueOnce(new Error("credential clear failed"));
    const warn = vi.spyOn(console, "warn").mockImplementation(() => undefined);
    try {
      await expect(auth.init()).resolves.toBeUndefined();

      expect(auth.getStatus().signedIn).toBe(false);
      expect(auth.getToken()).toBeNull();
      expect(store.clear).toHaveBeenCalledOnce();
      expect(getProfile()).toEqual(PROFILE);
      expect(console.warn).toHaveBeenCalledWith("[auth] failed to clear expired credential:", "credential clear failed");
    } finally {
      warn.mockRestore();
    }
  });

  it("emits signed-out status when an in-memory credential expires mid-session", async () => {
    let now = 10_000;
    const { auth, store, changes, getProfile } = makeService({
      credential: VALID,
      profile: PROFILE,
      now: () => now,
    });
    await auth.init();
    expect(auth.getStatus().signedIn).toBe(true);

    now = 10_000 + HOUR_MS;

    expect(auth.getStatus()).toMatchObject({
      signedIn: false,
      runtimeSlot: "primary",
      platformHost: "https://app.matrix-os.com",
    });
    expect(auth.getToken()).toBeNull();
    expect(changes).toHaveLength(1);
    expect(changes.at(-1)).toMatchObject({
      signedIn: false,
      runtimeSlot: "primary",
      platformHost: "https://app.matrix-os.com",
    });
    await Promise.resolve();
    await Promise.resolve();
    expect(store.clear).toHaveBeenCalledOnce();
    expect(getProfile()).toEqual(PROFILE);
  });

  it("treats an expired credential as signed-out and withholds the token", async () => {
    const { auth, store, getProfile } = makeService({
      credential: { ...VALID, expiresAt: 9_000 },
      profile: PROFILE,
      now: 10_000,
    });
    await auth.init();
    expect(auth.getStatus().signedIn).toBe(false);
    expect(auth.getToken()).toBeNull();
    expect(store.clear).toHaveBeenCalledOnce();
    expect(getProfile()).toEqual(PROFILE);
  });

  it("withholds the token within the refresh skew window before exact expiry", async () => {
    const { auth } = makeService({
      credential: { ...VALID, expiresAt: 15_000 },
      profile: PROFILE,
      now: 10_000,
    });
    await auth.init();
    expect(auth.getToken()).toBeNull();
    expect(auth.getStatus().signedIn).toBe(false);
  });
});

describe("AuthService runtime selection", () => {
  it("rolls back a Studio navigation cancellation while the selected runtime credential is being saved", async () => {
    const saveStarted = deferred<void>();
    const finishSave = deferred<void>();
    const { auth, getProfile, peekCredential } = makeService({ credential: VALID, profile: PROFILE, now: 10_000,
      fetchFn: async () => jsonResponse({ accessToken: "r".repeat(64), expiresAt: 1_800_000_000_000, handle: "neo-review", slot: "review" }),
      beforeSaveCredential: async (credential) => {
        if (credential.accessToken === VALID.accessToken) return;
        saveStarted.resolve();
        await finishSave.promise;
      },
    });
    await auth.init();
    const controller = new AbortController();
    const selection = auth.selectRuntime("review", controller.signal);
    await saveStarted.promise;
    controller.abort();
    finishSave.resolve();
    await expect(selection).rejects.toThrow("Computer switch failed. Try again.");
    expect(peekCredential()).toEqual(VALID);
    expect(getProfile()).toEqual(PROFILE);
    expect(auth.getStatus()).toMatchObject({ signedIn: true, runtimeSlot: "primary" });
  });

  it.each([
    ["missing", null],
    ["another owner's", { ...PROFILE, userId: "previous-owner", platformHost: "https://previous.example" }],
  ] as const)("switches an authenticated owner with a %s profile cache", async (_label, profile) => {
    const fetchFn = vi.fn(async () => jsonResponse({ accessToken: "r".repeat(64),
      expiresAt: 1_800_000_000_000, handle: "neo-review", slot: "review" }));
    const { auth, getProfile, peekCredential } = makeService({ credential: VALID, profile, now: 10_000, fetchFn });
    await auth.init();
    expect(auth.getStatus()).toMatchObject({ signedIn: true, userId: VALID.userId, runtimeSlot: "primary" });
    await auth.selectRuntime("review");
    expect(fetchFn).toHaveBeenCalledOnce();
    expect(fetchFn.mock.calls[0]).toMatchObject(["https://api.matrix-os.com/api/auth/runtime-selection", {
      method: "POST", headers: { authorization: "Bearer tok" }, body: JSON.stringify({ slot: "review" }),
    }]);
    expect(getProfile()).toEqual({ userId: VALID.userId, handle: "neo-review",
      platformHost: "https://app.matrix-os.com", runtimeSlot: "review" });
    expect(peekCredential()?.accessToken).toBe("r".repeat(64));
    expect(auth.getStatus()).toMatchObject({ signedIn: true, runtimeSlot: "review", handle: "neo-review" });
  });

  it("keeps a missing profile and the original credential when profile persistence fails", async () => {
    const { auth, getProfile, peekCredential } = makeService({ credential: VALID, now: 10_000,
      fetchFn: async () => jsonResponse({ accessToken: "r".repeat(64), expiresAt: 1_800_000_000_000,
        handle: "neo-review", slot: "review" }),
      saveProfile: async () => { throw new Error("disk unavailable"); },
    });
    await auth.init();
    await expect(auth.selectRuntime("review")).rejects.toThrow("Computer switch failed. Try again.");
    expect(getProfile()).toBeNull();
    expect(peekCredential()).toEqual(VALID);
    expect(auth.getStatus()).toMatchObject({ signedIn: true, runtimeSlot: "primary" });
  });

  it("never recovers a profile without an unexpired authenticated credential", async () => {
    const fetchFn = vi.fn();
    const { auth, getProfile } = makeService({ credential: { ...VALID, expiresAt: 1 },
      profile: null, now: 10_000, fetchFn });
    await auth.init();
    await expect(auth.selectRuntime("review")).rejects.toThrow("Computer switch failed. Try again.");
    expect(fetchFn).not.toHaveBeenCalled();
    expect(getProfile()).toBeNull();
  });

  it("does not leave a recovered profile behind when expiry wins its slow write", async () => {
    const saveStarted = deferred<void>();
    const finishSave = deferred<void>();
    const { auth, getProfile, peekCredential } = makeService({ credential: VALID, now: 10_000,
      fetchFn: async () => jsonResponse({ accessToken: "r".repeat(64), expiresAt: 1_800_000_000_000,
        handle: "neo-review", slot: "review" }),
      saveProfile: async () => { saveStarted.resolve(); await finishSave.promise; },
    });
    await auth.init();
    const selection = auth.selectRuntime("review");
    await saveStarted.promise;
    const expiry = auth.expireSession();
    finishSave.resolve();
    await expect(selection).rejects.toThrow("Computer switch failed. Try again.");
    await expiry;
    expect(getProfile()).toBeNull();
    expect(peekCredential()).toBeNull();
    expect(auth.getStatus().signedIn).toBe(false);
  });

  it("keeps the profile when expiry wins during credential persistence", async () => {
    const saveStarted = deferred<void>();
    const finishSave = deferred<void>();
    const fetchFn = vi.fn(async () => jsonResponse({
      accessToken: "r".repeat(64),
      expiresAt: 1_800_000_000_000,
      handle: "neo-review",
      slot: "review",
    }));
    const { auth, getProfile, peekCredential } = makeService({
      credential: VALID,
      profile: PROFILE,
      now: 10_000,
      fetchFn,
      beforeSaveCredential: async (credential) => {
        if (credential.accessToken === VALID.accessToken) return;
        saveStarted.resolve();
        await finishSave.promise;
      },
    });
    await auth.init();

    const selection = auth.selectRuntime("review");
    await saveStarted.promise;
    const expiry = auth.expireSession();
    finishSave.resolve();
    await expiry;

    await expect(selection).rejects.toThrow("Computer switch failed. Try again.");
    expect(auth.getStatus().signedIn).toBe(false);
    expect(peekCredential()).toBeNull();
    expect(getProfile()).toEqual(PROFILE);
  });

  it("does not restore a selected runtime after sign-out wins a slow exchange", async () => {
    const exchangeStarted = deferred<void>();
    const finishExchange = deferred<Response>();
    const fetchFn = vi.fn(async () => {
      exchangeStarted.resolve();
      return finishExchange.promise;
    });
    const { auth, getProfile, peekCredential } = makeService({
      credential: VALID,
      profile: PROFILE,
      now: 10_000,
      fetchFn,
    });
    await auth.init();

    const selection = auth.selectRuntime("review");
    await exchangeStarted.promise;
    await auth.signOut();
    finishExchange.resolve(jsonResponse({
      accessToken: "r".repeat(64),
      expiresAt: 1_800_000_000_000,
      handle: "neo-review",
      slot: "review",
    }));

    await expect(selection).rejects.toThrow("Computer switch failed. Try again.");
    expect(auth.getStatus().signedIn).toBe(false);
    expect(peekCredential()).toBeNull();
    expect(getProfile()).toBeNull();
  });

  it("exchanges and persists a slot-bound credential before changing runtime", async () => {
    const replacementToken = "r".repeat(64);
    const fetchFn = vi.fn(async () => jsonResponse({
      accessToken: replacementToken,
      expiresAt: 1_800_000_000_000,
      handle: "neo-review",
      slot: "review",
    }));
    const { auth, getProfile, peekCredential } = makeService({
      credential: VALID,
      profile: PROFILE,
      now: 10_000,
      fetchFn,
    });
    await auth.init();

    await auth.selectRuntime("review");

    expect(fetchFn).toHaveBeenCalledOnce();
    const [url, init] = fetchFn.mock.calls[0]!;
    expect(url).toBe("https://api.matrix-os.com/api/auth/runtime-selection");
    expect(init).toMatchObject({
      method: "POST",
      headers: {
        authorization: `Bearer ${VALID.accessToken}`,
        "content-type": "application/json",
      },
      body: JSON.stringify({ slot: "review" }),
    });
    expect(init?.signal).toBeInstanceOf(AbortSignal);
    expect(peekCredential()).toEqual({
      accessToken: replacementToken,
      expiresAt: 1_800_000_000_000,
      userId: "user-1",
      handle: "neo-review",
    });
    expect(getProfile()).toEqual({
      ...PROFILE,
      handle: "neo-review",
      runtimeSlot: "review",
    });
    expect(auth.getStatus()).toMatchObject({
      signedIn: true,
      handle: "neo-review",
      runtimeSlot: "review",
    });
  });

  it("keeps the current credential and profile when the exchange fails", async () => {
    const fetchFn = vi.fn(async () => jsonResponse({ error: "private upstream detail" }, 503));
    const { auth, getProfile, peekCredential } = makeService({
      credential: VALID,
      profile: PROFILE,
      now: 10_000,
      fetchFn,
    });
    await auth.init();

    await expect(auth.selectRuntime("review")).rejects.toThrow("Computer switch failed. Try again.");

    expect(fetchFn).toHaveBeenCalledOnce();
    expect(peekCredential()).toEqual(VALID);
    expect(getProfile()).toEqual(PROFILE);
    expect(auth.getStatus().runtimeSlot).toBe("primary");
  });

  it("rejects oversized exchange responses without replacing trusted state", async () => {
    const fetchFn = vi.fn(async () => new Response("x".repeat(16 * 1024 + 1), { status: 200 }));
    const { auth, getProfile, peekCredential } = makeService({
      credential: VALID,
      profile: PROFILE,
      now: 10_000,
      fetchFn,
    });
    await auth.init();

    await expect(auth.selectRuntime("review")).rejects.toThrow("Computer switch failed. Try again.");

    expect(peekCredential()).toEqual(VALID);
    expect(getProfile()).toEqual(PROFILE);
  });
});

describe("AuthService device flow", () => {
  it("selects the requested Clerk mode on the verification URL", async () => {
    const fetchFn = vi.fn(async (url: string) => {
      if (url.endsWith("/api/auth/device/code")) {
        return jsonResponse({
          deviceCode: "device-code",
          userCode: "ABCD-EFGH",
          verificationUri: "https://app.matrix-os.com/auth/device?user_code=ABCD-EFGH",
          expiresIn: 1,
          interval: 10,
        });
      }
      return jsonResponse({ error: "authorization_pending" }, 428);
    });
    const { auth } = makeService({ now: 10_000, fetchFn });

    const result = await auth.startDeviceFlow("sign-in");

    expect(result.verificationUri).toBe(
      "https://app.matrix-os.com/auth/device?user_code=ABCD-EFGH&mode=sign-in",
    );
  });

  it("does not restore a non-primary runtime after sign-out wins the exchange", async () => {
    const exchangeStarted = deferred<void>();
    const finishExchange = deferred<Response>();
    const fetchFn = vi.fn(async (url: string) => {
      if (url.endsWith("/api/auth/device/code")) {
        return jsonResponse({
          deviceCode: "device-1",
          userCode: "ABCD",
          verificationUri: "https://app.matrix-os.com/device",
          expiresIn: 600,
          interval: 5,
        });
      }
      if (url === "https://api.matrix-os.com/api/auth/runtime-selection") {
        exchangeStarted.resolve();
        return finishExchange.promise;
      }
      return jsonResponse({
        accessToken: "fresh-device-token",
        expiresAt: 1_800_000_000_000,
        userId: "user-1",
        handle: "neo",
      });
    });
    const { auth, getProfile, peekCredential } = makeService({
      profile: { ...PROFILE, runtimeSlot: "review" },
      now: 10_000,
      fetchFn,
    });
    await auth.init();

    await auth.startDeviceFlow();
    await exchangeStarted.promise;
    await auth.signOut();
    finishExchange.resolve(jsonResponse({
      accessToken: "s".repeat(64),
      expiresAt: 1_800_000_000_000,
      handle: "neo-review",
      slot: "review",
    }));
    await flushAuthFlow();

    expect(auth.getStatus().signedIn).toBe(false);
    expect(peekCredential()).toBeNull();
    expect(getProfile()).toBeNull();
  });

  it("exchanges a fresh device credential before restoring a non-primary runtime", async () => {
    const replacementToken = "s".repeat(64);
    const fetchFn = vi.fn(async (url: string) => {
      if (url.endsWith("/api/auth/device/code")) {
        return jsonResponse({
          deviceCode: "device-1",
          userCode: "ABCD",
          verificationUri: "https://app.matrix-os.com/device",
          expiresIn: 600,
          interval: 5,
        });
      }
      if (url === "https://api.matrix-os.com/api/auth/runtime-selection") {
        return jsonResponse({
          accessToken: replacementToken,
          expiresAt: 1_800_000_000_000,
          handle: "neo-review",
          slot: "review",
        });
      }
      return jsonResponse({
        accessToken: "fresh-device-token",
        expiresAt: 1_800_000_000_000,
        userId: "user-1",
        handle: "neo",
      });
    });
    const { auth, getProfile, peekCredential } = makeService({
      profile: { ...PROFILE, runtimeSlot: "review" },
      now: 10_000,
      fetchFn,
    });
    await auth.init();

    await auth.startDeviceFlow();
    await flushAuthFlow();

    expect(auth.getStatus()).toMatchObject({
      signedIn: true,
      handle: "neo-review",
      runtimeSlot: "review",
    });
    expect(peekCredential()).toMatchObject({
      accessToken: replacementToken,
      handle: "neo-review",
    });
    expect(getProfile()).toMatchObject({
      handle: "neo-review",
      runtimeSlot: "review",
    });
  });

  it("falls back to primary when a non-primary re-auth exchange is unavailable", async () => {
    const fetchFn = vi.fn(async (url: string) => {
      if (url.endsWith("/api/auth/device/code")) {
        return jsonResponse({
          deviceCode: "device-1",
          userCode: "ABCD",
          verificationUri: "https://app.matrix-os.com/device",
          expiresIn: 600,
          interval: 5,
        });
      }
      if (url === "https://api.matrix-os.com/api/auth/runtime-selection") {
        return jsonResponse({ error: "unavailable" }, 503);
      }
      return jsonResponse({
        accessToken: "fresh-device-token",
        expiresAt: 1_800_000_000_000,
        userId: "user-1",
        handle: "neo",
      });
    });
    const { auth, getProfile, peekCredential } = makeService({
      profile: { ...PROFILE, runtimeSlot: "review" },
      now: 10_000,
      fetchFn,
    });
    const warn = vi.spyOn(console, "warn").mockImplementation(() => undefined);
    try {
      await auth.init();
      await auth.startDeviceFlow();
      await flushAuthFlow();

      expect(auth.getStatus()).toMatchObject({
        signedIn: true,
        handle: "neo",
        runtimeSlot: "primary",
      });
      expect(peekCredential()).toMatchObject({ accessToken: "fresh-device-token", handle: "neo" });
      expect(getProfile()).toMatchObject({ handle: "neo", runtimeSlot: "primary" });
    } finally {
      warn.mockRestore();
    }
  });

  it("reuses a pending device flow instead of launching parallel poll loops", async () => {
    let codeRequests = 0;
    const tokenPromise = new Promise<Response>(() => undefined);
    const fetchFn = vi.fn(async (url: string) => {
      if (url.endsWith("/api/auth/device/code")) {
        codeRequests += 1;
        return jsonResponse({
          deviceCode: "device-1",
          userCode: "ABCD",
          verificationUri: "https://app.matrix-os.com/device",
          expiresIn: 600,
          interval: 5,
        });
      }
      return tokenPromise;
    });
    const { auth } = makeService({ now: 10_000, fetchFn });

    const first = await auth.startDeviceFlow();
    const second = await auth.startDeviceFlow();

    expect(first).toEqual(second);
    expect(codeRequests).toBe(1);
  });

  it("does not restore credentials when an in-flight poll resolves after sign-out", async () => {
    let resolveToken!: (response: Response) => void;
    const tokenPromise = new Promise<Response>((resolve) => {
      resolveToken = resolve;
    });
    const fetchFn = vi.fn(async (url: string) => {
      if (url.endsWith("/api/auth/device/code")) {
        return jsonResponse({
          deviceCode: "device-1",
          userCode: "ABCD",
          verificationUri: "https://app.matrix-os.com/device",
          expiresIn: 600,
          interval: 5,
        });
      }
      return tokenPromise;
    });
    const { auth, changes, getProfile, peekCredential } = makeService({ now: 10_000, fetchFn });

    await auth.startDeviceFlow();
    await auth.signOut();
    resolveToken(
      jsonResponse({
        accessToken: "late-token",
        expiresAt: 10_000 + HOUR_MS,
        userId: "user-1",
        handle: "neo",
      }),
    );
    await Promise.resolve();
    await Promise.resolve();

    expect(auth.getStatus().signedIn).toBe(false);
    expect(peekCredential()).toBeNull();
    expect(getProfile()).toBeNull();
    expect(changes).toHaveLength(1);
  });

  it("clears a credential save that completes after sign-out invalidates the device flow", async () => {
    let stored: StoredCredential | null = null;
    let profile: ConnectionProfile | null = null;
    const saveStarted = deferred<void>();
    const finishSave = deferred<void>();
    const credentialStore: CredentialStore = {
      load: vi.fn(async () => stored),
      save: vi.fn(async (credential) => {
        saveStarted.resolve();
        await finishSave.promise;
        stored = credential;
      }),
      clear: vi.fn(async () => {
        stored = null;
      }),
    };
    const saveProfile = vi.fn(async (nextProfile: ConnectionProfile) => {
      profile = nextProfile;
    });
    const clearProfile = vi.fn(async () => {
      profile = null;
    });
    const changes: AuthStatus[] = [];
    const fetchFn = vi.fn(async (url: string) => {
      if (url.endsWith("/api/auth/device/code")) {
        return jsonResponse({
          deviceCode: "device-1",
          userCode: "ABCD",
          verificationUri: "https://app.matrix-os.com/device",
          expiresIn: 600,
          interval: 5,
        });
      }
      return jsonResponse({
        accessToken: "late-token",
        expiresAt: 10_000 + HOUR_MS,
        userId: "user-1",
        handle: "neo",
      });
    });
    const auth = new AuthService({
      credentialStore,
      platformHost: "https://app.matrix-os.com",
      runtimeSelectionOrigin: "https://api.matrix-os.com",
      fetchFn,
      now: () => 10_000,
      loadProfile: async () => profile,
      saveProfile,
      clearProfile,
      onAuthChanged: (status) => changes.push(status),
    });

    await auth.startDeviceFlow();
    await saveStarted.promise;
    await auth.signOut();
    finishSave.resolve();
    await flushAuthFlow();

    expect(auth.getStatus().signedIn).toBe(false);
    expect(stored).toBeNull();
    expect(profile).toBeNull();
    expect(saveProfile).not.toHaveBeenCalled();
    expect(changes).toHaveLength(1);
  });

  it("emits signed-in status even when persistence fails after device authorization", async () => {
    const saveProfile = vi.fn(async () => {
      throw new Error("profile save failed");
    });
    const fetchFn = vi.fn(async (url: string) => {
      if (url.endsWith("/api/auth/device/code")) {
        return jsonResponse({
          deviceCode: "device-1",
          userCode: "ABCD",
          verificationUri: "https://app.matrix-os.com/device",
          expiresIn: 600,
          interval: 5,
        });
      }
      return jsonResponse({
        accessToken: "token-1",
        expiresAt: 10_000 + HOUR_MS,
        userId: "user-1",
        handle: "neo",
        runtimeSlot: "review",
        displayName: "Thomas Anderson",
      });
    });
    const { auth, store, changes } = makeService({ now: 10_000, fetchFn, saveProfile });
    vi.mocked(store.save).mockRejectedValueOnce(new Error("credential save failed"));
    const warn = vi.spyOn(console, "warn").mockImplementation(() => undefined);
    try {
      await auth.startDeviceFlow();
      await flushAuthFlow();

      expect(auth.getStatus()).toEqual({
        signedIn: true,
        handle: "neo",
        userId: "user-1",
        displayName: "Thomas Anderson",
        runtimeSlot: "review",
        platformHost: "https://app.matrix-os.com",
        authGeneration: 1,
      });
      expect(auth.poll()).toEqual({ status: "authorized", profile: { handle: "neo", userId: "user-1" } });
      expect(changes.at(-1)).toMatchObject({
        signedIn: true,
        handle: "neo",
        displayName: "Thomas Anderson",
      });
      expect(console.warn).toHaveBeenCalledWith("[auth] failed to persist credential:", "credential save failed");
      expect(console.warn).toHaveBeenCalledWith("[auth] failed to persist profile:", "profile save failed");
    } finally {
      warn.mockRestore();
    }
  });
});

describe("AuthService expireSession", () => {
  it("clears the credential, keeps the profile, and emits a signed-out change", async () => {
    const { auth, store, changes, getProfile } = makeService({
      credential: VALID,
      profile: PROFILE,
      now: 10_000,
    });
    await auth.init();
    await auth.expireSession();

    expect(auth.getToken()).toBeNull();
    expect(auth.getStatus().signedIn).toBe(false);
    expect(store.clear).toHaveBeenCalledOnce();
    expect(getProfile()).not.toBeNull();
    expect(auth.getStatus().platformHost).toBe("https://app.matrix-os.com");
    expect(changes.at(-1)).toMatchObject({ signedIn: false });
  });

  it("logs credential cleanup failures without re-throwing after expiry", async () => {
    const { auth, store, changes } = makeService({
      credential: VALID,
      profile: PROFILE,
      now: 10_000,
    });
    const cleanupError = new Error("credential clear failed");
    vi.mocked(store.clear).mockRejectedValueOnce(cleanupError);
    const warn = vi.spyOn(console, "warn").mockImplementation(() => undefined);
    try {
      await auth.init();

      await expect(auth.expireSession()).resolves.toBeUndefined();

      expect(auth.getStatus().signedIn).toBe(false);
      expect(changes.at(-1)).toMatchObject({
        signedIn: false,
        platformHost: "https://app.matrix-os.com",
      });
      expect(warn).toHaveBeenCalledWith("[auth] failed to clear expired credential:", "credential clear failed");
    } finally {
      warn.mockRestore();
    }
  });

  it("is a no-op when there is no active credential", async () => {
    const { auth, store, changes } = makeService({ credential: null, profile: PROFILE, now: 10_000 });
    await auth.init();
    await auth.expireSession();
    expect(store.clear).not.toHaveBeenCalled();
    expect(changes).toHaveLength(0);
  });

  it("emits signed-out status before persistent sign-out cleanup can fail", async () => {
    const { auth, store, changes } = makeService({
      credential: VALID,
      profile: PROFILE,
      now: 10_000,
    });
    const cleanupError = new Error("credential clear failed");
    vi.mocked(store.clear).mockRejectedValueOnce(cleanupError);
    const warn = vi.spyOn(console, "warn").mockImplementation(() => undefined);
    try {
      await auth.init();

      await expect(auth.signOut()).rejects.toThrow(cleanupError);

      expect(auth.getStatus().signedIn).toBe(false);
      expect(changes.at(-1)).toMatchObject({
        signedIn: false,
        runtimeSlot: "primary",
        platformHost: "https://app.matrix-os.com",
      });
    } finally {
      warn.mockRestore();
    }
  });

  it("does not start polling when sign-out races an in-flight device-code request", async () => {
    let resolveCode!: (response: Response) => void;
    const codePromise = new Promise<Response>((resolve) => {
      resolveCode = resolve;
    });
    let tokenRequests = 0;
    const fetchFn = vi.fn(async (url: string) => {
      if (url.endsWith("/api/auth/device/code")) return codePromise;
      tokenRequests += 1;
      return jsonResponse({
        accessToken: "late-token",
        expiresAt: Date.now() + 60_000,
        userId: "user-1",
        handle: "neo",
      });
    });
    const { auth, getProfile, peekCredential, store } = makeService({ now: 10_000, fetchFn });

    const flow = auth.startDeviceFlow();
    await Promise.resolve();
    await auth.signOut();
    resolveCode(
      jsonResponse({
        deviceCode: "device-1",
        userCode: "ABCD",
        verificationUri: "https://app.matrix-os.com/device",
        expiresIn: 600,
        interval: 5,
      }),
    );

    await expect(flow).rejects.toThrow("Sign-in request was canceled.");
    expect(auth.getStatus().signedIn).toBe(false);
    expect(tokenRequests).toBe(0);
    expect(peekCredential()).toBeNull();
    expect(getProfile()).toBeNull();
    expect(store.save).not.toHaveBeenCalled();
  });

  it("lists the canonical bounded computer inventory through trusted main", async () => {
    const inventory = {
      items: [{
        handle: "neo",
        runtimeSlot: "primary",
        label: "Main Computer",
        availability: "available",
        kind: "customer",
        hostedRegion: "eu-central",
        gatewayPath: "/vm/neo",
        capabilities: [],
      }],
      selectedSlot: "primary",
      hasMore: false,
      limit: 20,
    };
    const fetchFn = vi.fn(async () => jsonResponse(inventory));
    const { auth } = makeService({
      now: 10_000,
      credential: {
        accessToken: "opaque-runtime-token",
        expiresAt: HOUR_MS,
        userId: "user-1",
        handle: "neo",
      },
      profile: {
        handle: "neo",
        userId: "user-1",
        platformHost: "https://app.matrix-os.com",
        runtimeSlot: "primary",
      },
      fetchFn,
    });
    await auth.init();

    await expect(auth.listRuntimeComputers()).resolves.toEqual(inventory);
    expect(fetchFn).toHaveBeenCalledWith(
      "https://app.matrix-os.com/api/auth/computers?include=owned&includeHostedRegion=1",
      expect.objectContaining({
        method: "GET",
        headers: { authorization: "Bearer opaque-runtime-token" },
      }),
    );
  });

  it("retries runtime selection on the app origin after an API transport failure", async () => {
    const fetchFn = vi.fn(async (url: string) => {
      if (url === "https://api.matrix-os.com/api/auth/runtime-selection") {
        throw new TypeError("network unavailable");
      }
      return jsonResponse({
        accessToken: "r".repeat(64),
        expiresAt: 1_800_000_000_000,
        handle: "review",
        slot: "review",
      });
    });
    const { auth } = makeService({ now: 10_000, credential: VALID, profile: PROFILE, fetchFn });
    await auth.init();

    await auth.selectRuntime("review");

    expect(fetchFn.mock.calls.map(([url]) => url)).toEqual([
      "https://api.matrix-os.com/api/auth/runtime-selection",
      "https://app.matrix-os.com/api/auth/runtime-selection",
    ]);
    expect(auth.getStatus()).toMatchObject({ signedIn: true, handle: "review", runtimeSlot: "review" });
  });

  it("contains malformed computer inventory responses behind a generic error", async () => {
    const { auth } = makeService({
      now: 10_000,
      credential: {
        accessToken: "opaque-runtime-token",
        expiresAt: HOUR_MS,
        userId: "user-1",
        handle: "neo",
      },
      profile: {
        handle: "neo",
        userId: "user-1",
        platformHost: "https://app.matrix-os.com",
        runtimeSlot: "primary",
      },
      fetchFn: async () => jsonResponse({ accessToken: "leaked", items: [] }),
    });
    await auth.init();

    await expect(auth.listRuntimeComputers()).rejects.toThrow("Runtime computers unavailable");
  });

  it("expires the session when the computer inventory returns 401", async () => {
    const fetchFn = vi.fn(async () => new Response("unauthorized", { status: 401 }));
    const { auth, changes, peekCredential } = makeService({
      now: 10_000,
      credential: VALID,
      profile: PROFILE,
      fetchFn,
    });
    await auth.init();
    const warn = vi.spyOn(console, "warn").mockImplementation(() => undefined);
    try {
      await expect(auth.listRuntimeComputers()).rejects.toThrow("Runtime computers unavailable");
    } finally {
      warn.mockRestore();
    }

    expect(auth.getStatus().signedIn).toBe(false);
    expect(peekCredential()).toBeNull();
    expect(changes.at(-1)?.signedIn).toBe(false);
  });

  it("keeps the session when the computer inventory fails without an auth error", async () => {
    const fetchFn = vi.fn(async () => new Response("upstream down", { status: 503 }));
    const { auth, peekCredential } = makeService({
      now: 10_000,
      credential: VALID,
      profile: PROFILE,
      fetchFn,
    });
    await auth.init();
    const warn = vi.spyOn(console, "warn").mockImplementation(() => undefined);
    try {
      await expect(auth.listRuntimeComputers()).rejects.toThrow("Runtime computers unavailable");
    } finally {
      warn.mockRestore();
    }

    expect(auth.getStatus().signedIn).toBe(true);
    expect(peekCredential()).not.toBeNull();
  });
});

// Visual QA 15:59 (t1jb): a signed-in Desktop switched to Studio and landed on the signed-out Welcome. Studio called a
// platform operation the older platform didn't know; that request came back 401 and the renderer reported the session
// expired. An app newer than its platform must never sign the user out: main asks the platform's own auth check
// first and drops the session only when the platform rejects the token too.
describe("AuthService confirmSessionExpired", () => {
  const inventoryOk = () => jsonResponse({ items: [], selectedSlot: null, hasMore: false, limit: 20 });

  it("confirms a renderer 401 using the system clock when no clock is injected", async () => {
    const clock = vi.spyOn(Date, "now").mockReturnValue(10_000);
    const fetchFn = vi.fn(async () => inventoryOk());
    const { auth } = makeService({ credential: VALID, profile: PROFILE, fetchFn });
    try {
      await auth.init();
      await auth.confirmSessionExpired();
      await auth.confirmSessionExpired();
      expect(fetchFn).toHaveBeenCalledTimes(1);
      expect(auth.getStatus().signedIn).toBe(true);
    } finally {
      clock.mockRestore();
    }
  });

  it("keeps a session the platform still accepts (one operation's 401 is not an expired token)", async () => {
    const fetchFn = vi.fn(async () => inventoryOk());
    const { auth, peekCredential, changes } = makeService({ now: 10_000, credential: VALID, profile: PROFILE, fetchFn });
    await auth.init();
    const before = changes.length;
    const warn = vi.spyOn(console, "warn").mockImplementation(() => undefined);
    try { await auth.confirmSessionExpired(); } finally { warn.mockRestore(); }
    expect(fetchFn).toHaveBeenCalledTimes(1);
    expect(String(fetchFn.mock.calls[0]![0])).toContain("/api/auth/computers");
    expect(auth.getStatus().signedIn).toBe(true);
    expect(peekCredential()).not.toBeNull();
    expect(changes.length).toBe(before);
  });

  it("drops the session when the platform rejects the token too", async () => {
    const fetchFn = vi.fn(async () => new Response("unauthorized", { status: 401 }));
    const { auth, peekCredential, changes } = makeService({ now: 10_000, credential: VALID, profile: PROFILE, fetchFn });
    await auth.init();
    const warn = vi.spyOn(console, "warn").mockImplementation(() => undefined);
    try { await auth.confirmSessionExpired(); } finally { warn.mockRestore(); }
    expect(auth.getStatus().signedIn).toBe(false);
    expect(peekCredential()).toBeNull();
    expect(changes.at(-1)?.signedIn).toBe(false);
  });

  it("keeps the session when the check itself fails (network or 5xx)", async () => {
    const fetchFn = vi.fn(async () => new Response("upstream down", { status: 503 }));
    const { auth, peekCredential } = makeService({ now: 10_000, credential: VALID, profile: PROFILE, fetchFn });
    await auth.init();
    const warn = vi.spyOn(console, "warn").mockImplementation(() => undefined);
    try { await auth.confirmSessionExpired(); } finally { warn.mockRestore(); }
    expect(auth.getStatus().signedIn).toBe(true);
    expect(peekCredential()).not.toBeNull();
  });

  it("shares one check across concurrent reports and trusts a fresh confirmation for 30 s", async () => {
    let now = 10_000;
    const gate = deferred<Response>();
    const fetchFn = vi.fn(() => gate.promise);
    const { auth } = makeService({ now: () => now, credential: VALID, profile: PROFILE, fetchFn });
    await auth.init();
    const warn = vi.spyOn(console, "warn").mockImplementation(() => undefined);
    try {
      const reports = [auth.confirmSessionExpired(), auth.confirmSessionExpired(), auth.confirmSessionExpired()];
      gate.resolve(inventoryOk());
      await Promise.all(reports);
      expect(fetchFn).toHaveBeenCalledTimes(1);
      fetchFn.mockImplementation(async () => inventoryOk());
      now += 29_000;
      await auth.confirmSessionExpired();
      expect(fetchFn).toHaveBeenCalledTimes(1);
      now += 2_000;
      await auth.confirmSessionExpired();
      expect(fetchFn).toHaveBeenCalledTimes(2);
    } finally { warn.mockRestore(); }
  });

  // t22n P2: if the computer keeps answering 401 while the platform keeps confirming the token, the user would sit
  // signed in with failing requests. After 3 confirmed-valid reports in 2 minutes main says so once, so the renderer
  // can offer 'Sign in again'. Faults: never telling the user, or telling them on every 401.
  it("tells the renderer once after 3 confirmed-valid 401 reports within 2 minutes", async () => {
    let now = 10_000;
    const onSessionRejected = vi.fn();
    const fetchFn = vi.fn(async () => inventoryOk());
    const { auth } = makeService({ now: () => now, credential: VALID, profile: PROFILE, fetchFn, onSessionRejected });
    await auth.init();
    const warn = vi.spyOn(console, "warn").mockImplementation(() => undefined);
    try {
      await auth.confirmSessionExpired();
      now += 40_000; await auth.confirmSessionExpired();
      expect(onSessionRejected).not.toHaveBeenCalled();
      now += 40_000; await auth.confirmSessionExpired();
      expect(onSessionRejected).toHaveBeenCalledTimes(1);
      now += 10_000; await auth.confirmSessionExpired();
      expect(onSessionRejected).toHaveBeenCalledTimes(1);
    } finally { warn.mockRestore(); }
  });

  it("does not count 401 reports spread wider than 2 minutes", async () => {
    let now = 10_000;
    const onSessionRejected = vi.fn();
    const { auth } = makeService({ now: () => now, credential: VALID, profile: PROFILE, fetchFn: vi.fn(async () => inventoryOk()), onSessionRejected });
    await auth.init();
    const warn = vi.spyOn(console, "warn").mockImplementation(() => undefined);
    try {
      for (let i = 0; i < 4; i++) { await auth.confirmSessionExpired(); now += 70_000; }
      expect(onSessionRejected).not.toHaveBeenCalled();
    } finally { warn.mockRestore(); }
  });

  // t22n nit: a check that couldn't answer is not retried on every report; it waits 10 s.
  it("backs off for 10 s after a check that couldn't answer", async () => {
    let now = 10_000;
    const fetchFn = vi.fn(async () => new Response("upstream down", { status: 503 }));
    const { auth } = makeService({ now: () => now, credential: VALID, profile: PROFILE, fetchFn });
    await auth.init();
    const warn = vi.spyOn(console, "warn").mockImplementation(() => undefined);
    try {
      await auth.confirmSessionExpired();
      now += 9_000; await auth.confirmSessionExpired();
      expect(fetchFn).toHaveBeenCalledTimes(1);
      now += 2_000; await auth.confirmSessionExpired();
      expect(fetchFn).toHaveBeenCalledTimes(2);
    } finally { warn.mockRestore(); }
  });
});

describe("AuthService auth generation", () => {
  it("advances the auth generation whenever the credential is replaced or dropped", async () => {
    const fetchFn = vi.fn(async (url: string) => {
      if (url.endsWith("/api/auth/device/code")) {
        return jsonResponse({
          deviceCode: "device-1",
          userCode: "ABCD",
          verificationUri: "https://app.matrix-os.com/device",
          expiresIn: 600,
          interval: 5,
        });
      }
      return jsonResponse({
        accessToken: "fresh-device-token",
        expiresAt: 1_800_000_000_000,
        userId: "user-1",
        handle: "neo",
      });
    });
    const { auth } = makeService({ profile: PROFILE, now: 10_000, fetchFn });
    await auth.init();
    const initialGeneration = auth.getStatus().authGeneration;

    await auth.startDeviceFlow();
    await flushAuthFlow();
    expect(auth.getStatus().signedIn).toBe(true);
    const firstSessionGeneration = auth.getStatus().authGeneration;
    expect(firstSessionGeneration).not.toBe(initialGeneration);

    await auth.expireSession();
    const expiredGeneration = auth.getStatus().authGeneration;
    expect(expiredGeneration).not.toBe(firstSessionGeneration);

    // A replacement session with an identical handle/host/slot must still get
    // a distinct generation so renderer caches keyed on it cannot leak.
    await auth.startDeviceFlow();
    await flushAuthFlow();
    expect(auth.getStatus().signedIn).toBe(true);
    expect(auth.getStatus().authGeneration).not.toBe(firstSessionGeneration);
    expect(auth.getStatus().authGeneration).not.toBe(expiredGeneration);
  });

  it("advances the auth generation on runtime credential exchange and sign-out", async () => {
    const fetchFn = vi.fn(async (url: string) => {
      if (url === "https://api.matrix-os.com/api/auth/runtime-selection") {
        return jsonResponse({
          accessToken: "s".repeat(64),
          expiresAt: 1_800_000_000_000,
          handle: "neo-review",
          slot: "review",
        });
      }
      return jsonResponse({});
    });
    const { auth } = makeService({ credential: VALID, profile: PROFILE, now: 10_000, fetchFn });
    await auth.init();
    const beforeSwitch = auth.getStatus().authGeneration;

    await auth.selectRuntime("review");
    const afterSwitch = auth.getStatus().authGeneration;
    expect(afterSwitch).not.toBe(beforeSwitch);

    await auth.signOut();
    expect(auth.getStatus().authGeneration).not.toBe(afterSwitch);
  });
});

describe("AuthService.issueRuntimeToken", () => {
  const issued = { accessToken: "t".repeat(64), expiresAt: 1_800_000_000_000, handle: "neo-review", slot: "review" };

  it("mints a slot-bound token without persisting it or changing the selected computer", async () => {
    vi.spyOn(console, "warn").mockImplementation(() => undefined);
    const fetchFn = vi.fn(async () => jsonResponse(issued));
    const { auth, store, getProfile, peekCredential, changes } = makeService({ credential: VALID, profile: PROFILE, now: 10_000, fetchFn });
    await auth.init();
    const before = auth.getStatus();
    const saves = vi.mocked(store.save).mock.calls.length;

    await expect(auth.issueRuntimeToken("review")).resolves.toEqual({
      accessToken: issued.accessToken, expiresAt: issued.expiresAt, handle: "neo-review",
    });

    expect(vi.mocked(store.save).mock.calls.length).toBe(saves);
    expect(peekCredential()).toEqual(VALID);
    expect(getProfile()).toEqual(PROFILE);
    expect(auth.getStatus()).toEqual(before);
    expect(auth.getToken()).toBe(VALID.accessToken);
    expect(changes.filter((status) => status.authGeneration !== before.authGeneration)).toEqual([]);
  });

  it("discards a token minted across a sign-out", async () => {
    vi.spyOn(console, "warn").mockImplementation(() => undefined);
    const started = deferred<void>();
    const release = deferred<Response>();
    const fetchFn = vi.fn(async () => { started.resolve(); return release.promise; });
    const { auth } = makeService({ credential: VALID, profile: PROFILE, now: 10_000, fetchFn });
    await auth.init();
    const pending = auth.issueRuntimeToken("review");
    await started.promise;
    await auth.signOut();
    release.resolve(jsonResponse(issued));
    await expect(pending).rejects.toThrow();
  });

  it("fails with a generic error when signed out or rejected", async () => {
    vi.spyOn(console, "warn").mockImplementation(() => undefined);
    const signedOut = makeService({ now: 10_000 });
    await signedOut.auth.init();
    await expect(signedOut.auth.issueRuntimeToken("review")).rejects.toThrow();

    const rejected = makeService({ credential: VALID, profile: PROFILE, now: 10_000,
      fetchFn: async () => jsonResponse({ error: "pg: relation \"machines\" does not exist" }, 500) });
    await rejected.auth.init();
    const failure = await rejected.auth.issueRuntimeToken("review").catch((error: Error) => error.message);
    expect(failure).not.toContain("pg:");
  });

  it("reports the platform's rate limit with a bounded retry delay", async () => {
    vi.spyOn(console, "warn").mockImplementation(() => undefined);
    const limited = (retryAfter: string | null) => makeService({ credential: VALID, profile: PROFILE, now: 10_000,
      fetchFn: async () => new Response("{}", { status: 429, headers: retryAfter === null ? {} : { "retry-after": retryAfter } }) });
    for (const [header, expected] of [["7", 7_000], [null, 60_000], ["0", 60_000], ["soon", 60_000], ["999999", 300_000]] as const) {
      const { auth } = limited(header);
      await auth.init();
      const failure = await auth.issueRuntimeToken("review").catch((error: unknown) => error);
      expect(failure, String(header)).toBeInstanceOf(RuntimeTokenRateLimitedError);
      expect((failure as RuntimeTokenRateLimitedError).retryAfterMs, String(header)).toBe(expected);
    }
  });
});
