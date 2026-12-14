// @vitest-environment jsdom
import { act, cleanup, renderHook } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { useNativeProjectIngress } from "@desktop/renderer/src/features/studio/use-native-project-ingress";
import { invoke } from "@desktop/renderer/src/lib/operator";

vi.mock("@desktop/renderer/src/lib/operator", () => ({ invoke: vi.fn() }));

afterEach(() => {
  cleanup();
  vi.resetAllMocks();
});

it("cancelling the Library Project lease stops checkout readback and subsequent stale submissions", async () => {
  const checkout = { projectId: "proj_ready", checkoutId: "checkout_ready", computerId: "local" };
  const path = "projects/ready";
  const resolving = Promise.withResolvers<unknown>();
  vi.mocked(invoke).mockImplementation(async (channel) => {
    if (channel === "studio:project-checkout-resolve") return resolving.promise as never;
    throw new Error("A retired Project lease reached the next IPC step");
  });
  const openProject = vi.fn(() => true);
  const onAcceptedHome = vi.fn(async () => undefined);
  const hook = renderHook(() => useNativeProjectIngress({
    deviceId: "00000000-0000-4000-8000-000000000001",
    computerName: "This computer", computers: [{ id: "local", label: "This computer", connection: "connected" }],
    machines: [], scopeKey: "local", selectedComputerId: "local",
    foreground: "terminal", readForeground: () => "terminal", readFocusedPane: () => "local:t1",
    openProject, onAcceptedHome,
  }));
  const page = new AbortController();
  let release: (() => void) | void;
  act(() => { release = hook.result.current.openLibrarySession(page.signal); });
  expect(release).toBeTypeOf("function");
  expect(hook.result.current.controller.request).toBeNull();

  const stale = hook.result.current.browserHost.bindingFor("local")!;
  expect(stale.signal.aborted).toBe(false);
  const pending = stale.openProject!(path, page.signal);
  expect(invoke).toHaveBeenCalledExactlyOnceWith("studio:project-checkout-resolve", { computerId: "local", path });
  act(() => { page.abort(); release?.(); });
  resolving.resolve({ status: "ok", result: { ...checkout, path: "/home/fixture/projects/ready" } });

  expect(await pending).toEqual({ status: "error", code: "target_changed" });
  expect(stale.signal.aborted).toBe(true);
  expect(await stale.openProject!(path)).toEqual({ status: "error", code: "target_changed" });
  expect(invoke).toHaveBeenCalledOnce();
  expect(openProject).not.toHaveBeenCalled();
  expect(onAcceptedHome).not.toHaveBeenCalled();
});
