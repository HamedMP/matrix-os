// @vitest-environment jsdom
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { renderHook, waitFor } from "@testing-library/react";
import React, { type ReactNode } from "react";
import { expect, test, vi } from "vitest";
import { useWebStudioComputerLabel } from "../../shell/src/components/studio/use-web-studio-computer";
import type { HostedWebTerminalBinding } from "../../shell/src/lib/web-terminal-binding";

vi.mock("@/lib/web-computer-inventory", () => ({
  loadWebComputers: async () => ({ slot: "design", inventory: { items: [
    { handle: "fixture", runtimeSlot: "primary", label: "Main computer" },
    { handle: "fixture", runtimeSlot: "design", label: "Design computer" },
  ] } }),
}));

test("the verified runtime label disappears when the document leaves its route", async () => {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const wrapper = ({ children }: { children: ReactNode }) => <QueryClientProvider client={client}>{children}</QueryClientProvider>;
  const binding = {
    gatewayUrl: "https://matrix.test/vm/fixture/~runtime/design", generation: 1,
    signal: new AbortController().signal, target: { runtimeSlot: "design" },
  } as HostedWebTerminalBinding;
  const hook = renderHook(({ pinned }: { pinned: HostedWebTerminalBinding | null }) => useWebStudioComputerLabel(pinned, true),
    { initialProps: { pinned: binding }, wrapper });
  await waitFor(() => expect(hook.result.current).toBe("Design computer"));
  hook.rerender({ pinned: null });
  expect(hook.result.current).toBe("Current computer");
  hook.unmount();
  client.clear();
});
