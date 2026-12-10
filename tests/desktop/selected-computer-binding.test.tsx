// @vitest-environment jsdom
import React from "react";
import { act, cleanup, render, waitFor } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { useComputerClient, type ComputerBinding } from "@matrix-os/ui/computers";
import { createBoundProviderSettingsTransport } from "@matrix-os/ui/provider-settings-transport";
import { disconnectedSnapshot } from "../ui/chat-provider-settings-fixture";
import { DesktopComputerBindingProvider } from "../../desktop/src/renderer/src/features/settings/DesktopComputerBindingProvider";
import { useStudioTarget } from "../../desktop/src/renderer/src/features/studio/studio-actions";
import { useConnection } from "../../desktop/src/renderer/src/stores/connection";
import { createApiClient } from "../../desktop/src/renderer/src/lib/api";

afterEach(() => {
  cleanup();
  useStudioTarget.setState(useStudioTarget.getInitialState(), true);
  useConnection.setState(useConnection.getInitialState(), true);
  vi.unstubAllGlobals();
});

it("aborts a hosted read and refuses further writes when This Mac has only a terminal", async () => {
  let machineId = "main-machine";
  const fetcher = vi.fn(async (url: string, init?: RequestInit) => {
    if (url.includes("/api/system/info")) return Response.json({ runtime: { machineId, runtimeSlot: "primary" } });
    if (machineId === "replacement" && init?.method === "GET") return Response.json(disconnectedSnapshot());
    return new Promise<Response>((_, reject) => {
      init?.signal?.addEventListener("abort", () => reject(new DOMException("Aborted", "AbortError")), { once: true });
    });
  });
  vi.stubGlobal("fetch", fetcher);
  const baseUrl = "https://app.example.test";
  useConnection.setState({ status: "signed-in", userId: "a", runtimeSlot: "primary", authGeneration: 3,
    api: createApiClient({ baseUrl, getRuntimeSlot: () => "primary" }) });
  const bind = (value: ComputerBinding) => value;
  let binding: ComputerBinding | null = null;
  type Settings = ReturnType<typeof createBoundProviderSettingsTransport>;
  let settings: Settings | null = null;
  function Consumer() {
    binding = useComputerClient("chat", bind);
    settings = useComputerClient("provider-settings-v3", createBoundProviderSettingsTransport);
    return null;
  }
  render(<DesktopComputerBindingProvider enabled><Consumer /></DesktopComputerBindingProvider>);
  await waitFor(() => expect(binding?.target.machineId).toBe("main-machine"));
  const hosted = binding! as ComputerBinding;
  const first = settings! as Settings;
  const pending = first.getSnapshot().catch(() => "aborted");
  await waitFor(() => expect(fetcher.mock.calls.some(([url]) => url.includes("/api/ai/provider-settings?"))).toBe(true));
  act(() => useStudioTarget.getState().setSelection("local"));
  expect(binding).toBeNull();
  expect(settings).toBeNull();
  await expect(pending).resolves.toBe("aborted");
  const calls = fetcher.mock.calls.length;
  await expect(hosted.request("/api/ai/provider-settings/actions", { method: "POST", body: {} })).rejects.toThrow();
  expect(fetcher).toHaveBeenCalledTimes(calls);
  machineId = "replacement";
  act(() => useStudioTarget.getState().setSelection("all"));
  await waitFor(() => expect(binding?.target.machineId).toBe("replacement"));
  const second = settings! as Settings;
  expect(second).not.toBe(first);
  await expect(second.getSnapshot()).resolves.toMatchObject({ revision: 1 });
  act(() => useConnection.setState({ status: "signed-out" }));
  const afterSignOut = fetcher.mock.calls.length;
  await expect(second.mutate({ type: "set_harness_enabled", harnessInstanceId: "harness_pi",
    enabled: true, expectedRevision: 1, idempotencyKey: "test-after-disconnect" })).rejects.toThrow();
  expect(fetcher).toHaveBeenCalledTimes(afterSignOut);
});
