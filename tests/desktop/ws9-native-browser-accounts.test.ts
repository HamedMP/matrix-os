import { describe, expect, it, vi } from "vitest";
import { browserFileProviders, browserTabsPersistence } from "../../desktop/src/renderer/src/features/browser/Ws9NativeBrowser";

vi.mock("electron", () => ({ net: { request: vi.fn() }, session: { fromPartition: vi.fn() } }));

// Detects: one installation-wide tab store, where the next account on a shared Mac
// would see (and load through its own computer) the previous account's URLs.
describe("WS-9 Electron Browser tabs per account", () => {
  function memoryStorage() {
    const store = new Map<string, string>();
    return {
      store,
      storage: {
        getItem: (key: string) => store.get(key) ?? null,
        setItem: (key: string, value: string) => { store.set(key, value); },
        removeItem: (key: string) => { store.delete(key); },
      },
    };
  }
  const tabs = (url: string) => ({
    version: 1 as const,
    tabs: [{ tabId: "bt_0000000000000000000000a1", computerId: "local", mode: "this_mac" as const, url }],
    activeTabId: "bt_0000000000000000000000a1",
    lastComputerId: "local",
  });

  it("keeps each signed-in account's tabs apart", () => {
    const { storage } = memoryStorage();
    browserTabsPersistence("user_alice", storage)!.save(tabs("https://alice.example/"));
    expect(browserTabsPersistence("user_bob", storage)!.load()).toBeNull();
    browserTabsPersistence("user_bob", storage)!.save(tabs("https://bob.example/"));
    expect(JSON.stringify(browserTabsPersistence("user_alice", storage)!.load())).toContain("alice.example");
    expect(JSON.stringify(browserTabsPersistence("user_bob", storage)!.load())).not.toContain("alice.example");
  });

  it("reads file:// only on the active computer, bound to its sign-in (Codex r3 P0)", async () => {
    const seen: Array<{ slot: string; session: unknown }> = [];
    const make = (slot: string, session: unknown = null): unknown => ({
      forRuntime: (next: string) => make(next, session),
      forSession: (next: unknown) => make(slot, next),
      get: async () => { seen.push({ slot, session }); return { path: "", entries: [], nextCursor: null }; },
    });
    const computers = [
      { id: "computer:primary", name: "Main", kind: "cloud" as const, status: "online" as const, streamed: true },
      { id: "computer:build", name: "Build", kind: "cloud" as const, status: "online" as const, streamed: true },
      { id: "local", name: "This Mac", kind: "this_mac" as const, status: "online" as const, streamed: false },
    ];
    const providers = browserFileProviders(make("primary") as never, computers, "primary", 4);
    expect([...providers.keys()]).toEqual(["computer:primary"]);
    await providers.get("computer:primary")!.list("");
    expect(seen).toEqual([{ slot: "primary", session: { runtimeSlot: "primary", authGeneration: 4 } }]);
  });

  it("saves nothing while signed out", () => {
    const { storage, store } = memoryStorage();
    expect(browserTabsPersistence(null, storage)).toBeUndefined();
    expect(store.size).toBe(0);
  });

  it("never hands the old installation-wide tabs to an account (they have no owner)", () => {
    // Codex r2 P0: on a shared Mac the first account to open Browser would see the previous user's URLs.
    const { storage, store } = memoryStorage();
    store.set("matrix.desktop.browser.session.v1", JSON.stringify({ tabs: [{ url: "https://old.example/" }] }));
    expect(browserTabsPersistence("user_alice", storage)!.load()).toBeNull();
    expect(browserTabsPersistence("user_bob", storage)!.load()).toBeNull();
    // Today's Browser (WS-9 off) keeps its own tabs.
    expect(store.has("matrix.desktop.browser.session.v1")).toBe(true);
  });
});
