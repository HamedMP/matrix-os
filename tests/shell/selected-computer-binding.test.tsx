// @vitest-environment jsdom
import React from "react";
import { act, cleanup, render, waitFor } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { useComputerClient, type ComputerBinding } from "@matrix-os/ui/computers";
import { WebComputerBindingProvider } from "../../shell/src/components/settings/sections/WebComputerBindingProvider";
import { createBoundWebProviderSettingsTransport } from "../../shell/src/lib/provider-settings-transport";
import { disconnectedSnapshot } from "../ui/chat-provider-settings-fixture";

afterEach(() => { cleanup(); vi.unstubAllGlobals(); });

it("aborts both features on switch and rejects a retained write after disconnect", async () => {
  const origin = window.location.origin;
  const gateway = (name: string) => origin + "/vm/" + name;
  const seen: string[] = [];
  vi.stubGlobal("fetch", vi.fn(async (url: string, init?: RequestInit) => {
    seen.push(url);
    if (url.endsWith("/api/system/info")) {
      const handle = url.includes("/vm/second") ? "second" : "first";
      return Response.json({ runtime: { handle, runtimeSlot: "primary", machineId: handle + "-node" } });
    }
    if (url.includes("/vm/second/") && init?.method === "GET") return Response.json(disconnectedSnapshot());
    return new Promise<Response>((_, reject) => {
      init?.signal?.addEventListener("abort", () => reject(new DOMException("Aborted", "AbortError")), { once: true });
    });
  }));
  const bind = (b: ComputerBinding) => b;
  let settings: ReturnType<typeof createBoundWebProviderSettingsTransport> | null = null;
  let chat: ComputerBinding | null = null;
  function Consumers() {
    settings = useComputerClient("provider-settings-v3", createBoundWebProviderSettingsTransport);
    chat = useComputerClient("chat", bind);
    return null;
  }
  const session = { key: "session-a", isCurrent: () => true, token: async () => "fixture-token" };
  const page = (name: string) => <WebComputerBindingProvider gatewayUrl={gateway(name)} ownerId="owner-a"
    session={session}><Consumers /></WebComputerBindingProvider>;
  const view = render(page("first"));
  await waitFor(() => expect(chat?.target.machineId).toBe("first-node"));
  expect(chat).toMatchObject({
    documentGatewayUrl: gateway("first"),
    gatewayUrl: gateway("first") + "/~runtime/primary",
  });
  const first = settings! as ReturnType<typeof createBoundWebProviderSettingsTransport>;
  const read = first.getSnapshot().catch(() => "aborted");
  await waitFor(() => expect(seen.some(url => url.startsWith(gateway("first") + "/~runtime/primary/api/ai/provider-settings?"))).toBe(true));
  view.rerender(page("second"));
  await expect(read).resolves.toBe("aborted");
  await waitFor(() => expect(chat?.target.machineId).toBe("second-node"));
  const second = settings! as ReturnType<typeof createBoundWebProviderSettingsTransport>;
  await expect(second.getSnapshot()).resolves.toMatchObject({ revision: 1 });
  act(() => window.dispatchEvent(new Event("offline")));
  expect(settings).toBeNull();
  const calls = seen.length;
  await expect(second.mutate({ type: "set_harness_enabled", harnessInstanceId: "harness_pi",
    enabled: true, expectedRevision: 1, idempotencyKey: "test-after-disconnect" })).rejects.toThrow();
  expect(seen).toHaveLength(calls);
});
