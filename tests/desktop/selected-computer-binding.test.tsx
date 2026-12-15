// @vitest-environment jsdom
import React from "react";
import { act, cleanup, render, waitFor } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { parseChatExpectedTargetHeader } from "@matrix-os/contracts";
import { useComputerBinding, type ComputerBinding } from "@matrix-os/ui/computers";
import { DesktopComputerBindingProvider } from "../../desktop/src/renderer/src/features/settings/DesktopComputerBindingProvider";
import { useConnection } from "../../desktop/src/renderer/src/stores/connection";
import { createApiClient } from "../../desktop/src/renderer/src/lib/api";
import { DESKTOP_REQUEST_SESSION_HEADER, desktopRequestSessionKey } from "../../desktop/src/shared/request-session";

afterEach(() => {
  cleanup();
  useConnection.setState(useConnection.getInitialState(), true);
  vi.unstubAllGlobals();
});

it("uses the current main-injected session and retires when the selected machine or generation changes", async () => {
  let slot = "primary";
  let machineId = "main-machine";
  const fetcher = vi.fn(async (url: string, _init?: RequestInit) => {
    if (url.includes("/api/system/info")) return Response.json({ runtime: { machineId, runtimeSlot: slot } });
    return new Response(null, { status: 204 });
  });
  const api = createApiClient({ baseUrl: "https://app.example.test", getRuntimeSlot: () => slot, fetchFn: fetcher });
  useConnection.setState({ status: "signed-in", userId: "owner", runtimeSlot: slot, authGeneration: 3, api });
  let binding: ComputerBinding | null = null;
  function Consumer() {
    const value = useComputerBinding();
    binding = value.status === "bound" ? value.binding : null;
    return null;
  }
  const page = (selection: string) => <DesktopComputerBindingProvider enabled selection={selection}><Consumer /></DesktopComputerBindingProvider>;
  const view = render(page("all"));
  await waitFor(() => expect(binding?.target.machineId).toBe("main-machine"));
  const first = binding! as ComputerBinding;
  await first.request("/api/chats", { method: "POST", body: { title: "Test" } });
  const headers = new Headers(fetcher.mock.lastCall?.[1]?.headers);
  expect(headers.get(DESKTOP_REQUEST_SESSION_HEADER)).toBe(desktopRequestSessionKey({ runtimeSlot: "primary", authGeneration: 3 }));
  expect(parseChatExpectedTargetHeader(headers.get("x-matrix-expected-target") ?? undefined)).toEqual({ status: "present", target: first.target });
  expect(headers.has("authorization")).toBe(false);
  view.rerender(page("local"));
  expect(binding).toBeNull();
  const afterLocal = fetcher.mock.calls.length;
  await expect(first.request("/api/chats", { method: "POST" })).rejects.toThrow();
  expect(fetcher).toHaveBeenCalledTimes(afterLocal);
  slot = "owned-aabbccdd";
  machineId = "laptop-machine";
  act(() => useConnection.setState({ runtimeSlot: slot, authGeneration: 4 }));
  view.rerender(page("computer:owned-aabbccdd"));
  await waitFor(() => expect(binding?.target.machineId).toBe("laptop-machine"));
  const second = binding! as ComputerBinding;
  machineId = "replacement";
  const before = fetcher.mock.calls.filter(([url]) => url.includes("/api/chats")).length;
  await expect(second.request("/api/chats", { method: "POST" })).rejects.toThrow();
  expect(second.signal.aborted).toBe(true);
  expect(fetcher.mock.calls.filter(([url]) => url.includes("/api/chats"))).toHaveLength(before);
});
