// @vitest-environment jsdom
import { renderHook, waitFor, cleanup } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { useCommandStore } from "../../shell/src/stores/commands";
import { useDiscoverCommand } from "../../shell/src/components/discovery/use-discover-command";

const ids = () => [...useCommandStore.getState().commands.keys()];

describe("Web Desktop ⌘K 'Open Discover'", () => {
  afterEach(() => { cleanup(); vi.unstubAllGlobals(); });

  it("registers when Discover answers its status, opens the built-in window, and unregisters on unmount", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => new Response("{}", { status: 200 })));
    const open = vi.fn();
    const { unmount } = renderHook(() => useDiscoverCommand(open));
    await waitFor(() => expect(ids()).toContain("action:open-discover"));
    useCommandStore.getState().commands.get("action:open-discover")!.execute();
    expect(open).toHaveBeenCalledWith("Discover", "__discover__");
    unmount();
    expect(ids()).not.toContain("action:open-discover");
  });

  it("stays absent when the flags are off (503)", async () => {
    const fetchMock = vi.fn(async () => new Response("{}", { status: 503 }));
    vi.stubGlobal("fetch", fetchMock);
    renderHook(() => useDiscoverCommand(vi.fn()));
    await waitFor(() => expect(fetchMock).toHaveBeenCalled());
    await new Promise((r) => setTimeout(r, 20));
    expect(ids()).not.toContain("action:open-discover");
  });
});
