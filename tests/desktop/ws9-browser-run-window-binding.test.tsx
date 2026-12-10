// @vitest-environment jsdom
import { cleanup, renderHook, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { bindBrowserRunNavigation, studioBrowserRunNavigation, useBrowserRunNavigation } from "@matrix-os/ui/browser-runs";

/**
 * Electron Desktop: the live-view binding is the host that can show a run's window (the owner-control
 * surface in Browser runs). It declares the window while bound and releases it on unmount or sign-out.
 */
vi.mock("../../desktop/src/renderer/src/lib/matrix-client", () => ({ matrixClientFor: () => ({ call: vi.fn() }) }));
const { useConnection } = await import("../../desktop/src/renderer/src/stores/connection");
const { useBrowserRunsBinding } = await import("../../desktop/src/renderer/src/features/chat/use-browser-runs-binding");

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
});
