// @vitest-environment jsdom
import { act, cleanup, renderHook, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { bindBrowserRunNavigation, createBrowserRunsFixtureClient, studioBrowserRunNavigation, useBrowserRunNavigation } from "@matrix-os/ui/browser-runs";
import { studioHost } from "@matrix-os/ui/studio";

/**
 * Electron Desktop: the live-view binding is the host that can show a run's window (the owner-control
 * surface in Browser runs). It declares the window while bound and releases it on unmount or sign-out.
 */
vi.mock("../../desktop/src/renderer/src/lib/matrix-client", () => ({ matrixClientFor: () => ({ call: vi.fn() }) }));
const { useConnection } = await import("../../desktop/src/renderer/src/stores/connection");
const { desktopBrowserRunNavigation, useBrowserRunsBinding } = await import("../../desktop/src/renderer/src/features/chat/use-browser-runs-binding");

afterEach(() => { cleanup(); useConnection.setState({ api: null } as never); });

describe("Electron live-view binding declares the run window", () => {
  it("registers while a computer is connected and unregisters on unmount and sign-out", async () => {
    const release = bindBrowserRunNavigation({ ...studioBrowserRunNavigation, openRunWindow: studioBrowserRunNavigation.watch });
    const probe = renderHook(() => useBrowserRunNavigation());
    expect(probe.result.current.openRunWindow).toBeUndefined();

    useConnection.setState({ api: { baseUrl: "https://app.matrix-os.com" }, runtimeSlot: "primary" } as never);
    const binding = renderHook(() => useBrowserRunsBinding());
    await waitFor(() => expect(probe.result.current.openRunWindow).toBeTypeOf("function"));

    useConnection.setState({ api: null } as never);
    await waitFor(() => expect(probe.result.current.openRunWindow).toBeUndefined());

    useConnection.setState({ api: { baseUrl: "https://app.matrix-os.com" }, runtimeSlot: "primary" } as never);
    await waitFor(() => expect(probe.result.current.openRunWindow).toBeTypeOf("function"));
    binding.unmount();
    await waitFor(() => expect(probe.result.current.openRunWindow).toBeUndefined());
    release();
  });

  // WS-3 e59fb997b6: Electron's openTab({ kind: "builtin", path: "__browser__" }) opens the native Browser,
  // whose FollowedRunGate shows the focused run. Take control goes there, not to the Browser runs tab.
  it("Take control opens the native Browser tab on the named run", async () => {
    const run = (await createBrowserRunsFixtureClient({ now: () => new Date("2026-12-09T10:00:00.000Z") }).list({ limit: 100 })).runs.find((candidate) => candidate.state === "browsing")!;
    const openTab = vi.fn();
    const releaseHost = studioHost.bind({ openTab } as never);
    const release = bindBrowserRunNavigation(desktopBrowserRunNavigation);
    const probe = renderHook(() => useBrowserRunNavigation());
    useConnection.setState({ api: { baseUrl: "https://app.matrix-os.com" }, runtimeSlot: "primary" } as never);
    const binding = renderHook(() => useBrowserRunsBinding());
    await waitFor(() => expect(probe.result.current.openRunWindow).toBeTypeOf("function"));
    act(() => probe.result.current.openRunWindow!(run));
    expect(openTab).toHaveBeenCalledTimes(1);
    expect(openTab).toHaveBeenCalledWith(expect.objectContaining({ kind: "builtin", computerId: run.computerId, path: "__browser__" }), { title: "Browser" });
    binding.unmount();
    release();
    releaseHost?.();
  });
});
