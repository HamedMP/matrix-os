// @vitest-environment jsdom
import { describe, expect, it, vi } from "vitest";
import { act, renderHook } from "@testing-library/react";
import { publishBrowserNotice, useBrowserNotice } from "../../packages/ui/src/browser-runs/run-focus.js";
import { toast } from "sonner";
import { browserTabsPersistence, useBrowserNoticeToasts } from "../../desktop/src/renderer/src/features/browser/Ws9NativeBrowser";

vi.mock("electron", () => ({ net: { request: vi.fn() }, session: { fromPartition: vi.fn() } }));
vi.mock("sonner", () => ({ toast: vi.fn() }));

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

// ui-review on 0868ec9b56: the Electron Browser's notices (an Open in Browser page that couldn't open) go to the
// app's toast stack, like its other one-line notices (api-command-host).
describe("WS-9 Electron Browser notices", () => {
  it("shows each Browser notice as one toast, then clears it", () => {
    renderHook(() => useBrowserNoticeToasts());
    const seen = renderHook(() => useBrowserNotice());
    act(() => publishBrowserNotice("QA Laptop is offline, so the page didn't open."));
    expect(toast).toHaveBeenCalledWith("QA Laptop is offline, so the page didn't open.");
    expect(toast).toHaveBeenCalledTimes(1);
    expect(seen.result.current).toBeNull();
  });
});
