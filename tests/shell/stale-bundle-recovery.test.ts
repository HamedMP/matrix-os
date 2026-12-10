import { afterEach, describe, expect, it, vi } from "vitest";
import {
  classifyStaleBundleError,
  failedNextAssetUrl,
  recoverFromStaleBundleError,
  STALE_BUNDLE_RECOVERY_STORAGE_KEY,
} from "@/lib/stale-bundle-recovery";

function memoryStorage(initialValue?: string): Storage {
  const values = new Map<string, string>();
  if (initialValue !== undefined) values.set(STALE_BUNDLE_RECOVERY_STORAGE_KEY, initialValue);
  return {
    get length() { return values.size; },
    clear: () => values.clear(),
    getItem: (key) => values.get(key) ?? null,
    key: (index) => Array.from(values.keys())[index] ?? null,
    removeItem: (key) => values.delete(key),
    setItem: (key, value) => values.set(key, value),
  };
}

describe("stale shell bundle recovery", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("recognizes the production webpack ChunkLoadError and fingerprints its runtime", () => {
    const error = Object.assign(
      new Error("Loading chunk 4913 failed. (timeout: https://app.matrix-os.com/__platform-shell/_next/static/chunks/4913-33f6c7c99102b8d7.js)"),
      {
        name: "ChunkLoadError",
        stack: "at __webpack_require__.f.j (https://app.matrix-os.com/__platform-shell/_next/static/chunks/webpack-8e8abca4e92ce4e9.js:1:4021)",
      },
    );

    expect(classifyStaleBundleError(error)).toEqual({
      fingerprint: "webpack-8e8abca4e92ce4e9.js",
      kind: "chunk-load",
    });
  });

  it.each([
    new TypeError("Failed to fetch dynamically imported module: https://app.matrix-os.com/__platform-shell/_next/static/chunks/app/page-a1b2c3.js"),
    new Error("Loading CSS chunk 77 failed. (/__platform-shell/_next/static/css/77-a1b2c3.css)"),
  ])("recognizes browser variants only when they name a Next static asset", (error) => {
    expect(classifyStaleBundleError(error)).toEqual({
      fingerprint: "unknown-next-runtime",
      kind: "chunk-load",
    });
  });

  it.each([
    new TypeError("Failed to fetch"),
    new Error("Loading user document failed"),
    "Loading chunk 4913 failed",
    null,
  ])("does not reload for unrelated errors", (error) => {
    expect(classifyStaleBundleError(error)).toBeNull();
  });

  it("stores the claim before reloading and suppresses the same runtime generation", () => {
    const storage = memoryStorage();
    const reload = vi.fn();
    const error = Object.assign(new Error("Loading chunk 4913 failed. (/_next/static/chunks/4913.js)"), {
      name: "ChunkLoadError",
      stack: "at /_next/static/chunks/webpack-abc123def456.js:1:1",
    });

    expect(recoverFromStaleBundleError(error, { now: () => 1_000, reload, storage })).toBe(true);
    expect(reload).toHaveBeenCalledOnce();
    expect(JSON.parse(storage.getItem(STALE_BUNDLE_RECOVERY_STORAGE_KEY) ?? "null")).toEqual({
      attemptedAt: 1_000,
      fingerprint: "webpack-abc123def456.js",
      version: 1,
    });

    expect(recoverFromStaleBundleError(error, { now: () => 2_000, reload, storage })).toBe(false);
    expect(reload).toHaveBeenCalledOnce();
  });

  it("allows one recovery for a different runtime generation", () => {
    const storage = memoryStorage(JSON.stringify({
      attemptedAt: 1_000,
      fingerprint: "webpack-old11111111.js",
      version: 1,
    }));
    const reload = vi.fn();
    const error = Object.assign(new Error("Loading chunk 2 failed. (/_next/static/chunks/2.js)"), {
      name: "ChunkLoadError",
      stack: "at /_next/static/chunks/webpack-new22222222.js:1:1",
    });

    expect(recoverFromStaleBundleError(error, { now: () => 2_000, reload, storage })).toBe(true);
    expect(reload).toHaveBeenCalledOnce();
  });

  it("fails closed when session storage is unavailable or corrupt", () => {
    const reload = vi.fn();
    const error = Object.assign(new Error("Loading chunk 9 failed. (/_next/static/chunks/9.js)"), {
      name: "ChunkLoadError",
    });
    const throwingStorage = {
      getItem: () => { throw new DOMException("denied"); },
      setItem: vi.fn(),
    } as unknown as Storage;

    expect(recoverFromStaleBundleError(error, { now: () => 1_000, reload, storage: throwingStorage })).toBe(false);
    expect(recoverFromStaleBundleError(error, { now: () => 1_000, reload, storage: memoryStorage("not json") })).toBe(false);
    expect(reload).not.toHaveBeenCalled();
  });

  it("does not throw when browser policy blocks the sessionStorage getter", () => {
    const reload = vi.fn();
    const error = Object.assign(new Error("Loading chunk 9 failed. (/_next/static/chunks/9.js)"), {
      name: "ChunkLoadError",
    });
    const blockedWindow = Object.defineProperty({}, "sessionStorage", {
      get: () => { throw new DOMException("denied", "SecurityError"); },
    });
    vi.stubGlobal("window", blockedWindow);

    expect(() => recoverFromStaleBundleError(error, { reload })).not.toThrow();
    expect(recoverFromStaleBundleError(error, { reload })).toBe(false);
    expect(reload).not.toHaveBeenCalled();
  });

  describe("failed asset refresh", () => {
    const origin = "https://app.matrix-os.com";
    // The production report: a customer runtime chunk that failed during first boot.
    const chunkError = () => Object.assign(
      new Error("Loading chunk 8974 failed.\n(error: https://app.matrix-os.com/_next/static/chunks/app/page-cdf816dfe3eaf563.js)"),
      { name: "ChunkLoadError", stack: "at https://app.matrix-os.com/_next/static/chunks/webpack-b6868950b0cfc1cf.js:1:1" },
    );

    it("replaces the cached failure for the named chunk before the one guarded reload", async () => {
      const calls: string[] = [];
      const refreshAsset = vi.fn(async (url: string) => { calls.push(`refresh ${url}`); });
      const reload = vi.fn(() => { calls.push("reload"); });

      expect(recoverFromStaleBundleError(chunkError(), {
        now: () => 1_000, origin, refreshAsset, reload, storage: memoryStorage(),
      })).toBe(true);
      await vi.waitFor(() => expect(reload).toHaveBeenCalledOnce());

      expect(calls).toEqual([
        "refresh https://app.matrix-os.com/_next/static/chunks/app/page-cdf816dfe3eaf563.js",
        "reload",
      ]);
    });

    it("still reloads exactly once when the refresh fails", async () => {
      const storage = memoryStorage();
      const reload = vi.fn();
      const refreshAsset = vi.fn().mockRejectedValue(new TypeError("Failed to fetch"));
      vi.spyOn(console, "warn").mockImplementation(() => undefined);

      expect(recoverFromStaleBundleError(chunkError(), { now: () => 1_000, origin, refreshAsset, reload, storage })).toBe(true);
      await vi.waitFor(() => expect(reload).toHaveBeenCalledOnce());
      expect(recoverFromStaleBundleError(chunkError(), { now: () => 2_000, origin, refreshAsset, reload, storage })).toBe(false);
      expect(refreshAsset).toHaveBeenCalledOnce();
    });

    it.each([
      "Loading chunk 1 failed.\n(error: https://evil.example/_next/static/chunks/1.js)",
      "Loading chunk 1 failed.\n(error: https://app.matrix-os.com/api/account/delete)",
      "Loading chunk 1 failed. (/_next/static/chunks/1.js)",
    ])("refetches only a same-origin Next static URL: %s", (message) => {
      expect(failedNextAssetUrl(Object.assign(new Error(message), { name: "ChunkLoadError" }), origin)).toBeNull();
    });

    it("finishes downloading the replacement chunk before it reloads", async () => {
      const calls: string[] = [];
      const fetchMock = vi.fn(async (_url: string, init: RequestInit) => {
        calls.push(`fetch cache=${init.cache}`);
        return { arrayBuffer: async () => { calls.push("body read"); return new ArrayBuffer(0); } };
      });
      vi.stubGlobal("fetch", fetchMock);
      const reload = vi.fn(() => { calls.push("reload"); });

      expect(recoverFromStaleBundleError(chunkError(), {
        now: () => 1_000, origin, reload, storage: memoryStorage(),
      })).toBe(true);
      await vi.waitFor(() => expect(reload).toHaveBeenCalledOnce());

      expect(fetchMock).toHaveBeenCalledWith(
        "https://app.matrix-os.com/_next/static/chunks/app/page-cdf816dfe3eaf563.js",
        expect.objectContaining({ cache: "reload", credentials: "same-origin" }),
      );
      expect(calls).toEqual(["fetch cache=reload", "body read", "reload"]);
    });

    it("keeps the device-auth return URL because it reloads in place", async () => {
      const reload = vi.fn();
      const refreshAsset = vi.fn().mockResolvedValue(undefined);
      vi.stubGlobal("window", {
        location: { origin, reload, href: `${origin}/?device_return=%2Fauth%2Fdevice%3Fuser_code%3DABCD-EFGH` },
        sessionStorage: memoryStorage(),
      });

      expect(recoverFromStaleBundleError(chunkError(), { refreshAsset })).toBe(true);
      await vi.waitFor(() => expect(reload).toHaveBeenCalledOnce());
      expect(refreshAsset).toHaveBeenCalledWith(
        "https://app.matrix-os.com/_next/static/chunks/app/page-cdf816dfe3eaf563.js",
      );
    });
  });
});
