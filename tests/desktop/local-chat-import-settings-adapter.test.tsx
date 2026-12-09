// @vitest-environment jsdom
import React from "react";
import { act, cleanup, render } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import type { NativeChatImportAdapter } from "@matrix-os/ui";
import ChatImportSection from "@desktop/renderer/src/features/settings/sections/ChatImportSection";
import { createApiClient } from "@desktop/renderer/src/lib/api";
import { useConnection } from "@desktop/renderer/src/stores/connection";

const mocks = vi.hoisted(() => ({ invoke: vi.fn(), adapter: null as NativeChatImportAdapter | null, sourcesV2: false }));
vi.mock("@desktop/renderer/src/lib/operator", () => ({ invoke: mocks.invoke, onEvent: vi.fn() }));
vi.mock("@matrix-os/ui", () => ({ ChatImportPanel: ({ native, sourcesV2 }: { native: NativeChatImportAdapter; sourcesV2: boolean }) => {
  mocks.adapter = native;
  mocks.sourcesV2 = sourcesV2;
  return null;
} }));
afterEach(() => { cleanup(); mocks.invoke.mockReset(); useConnection.setState(useConnection.getInitialState(), true); });

async function renderSettings(growthEnabled: boolean) {
  const baseUrl = "https://gateway.test";
  const fetchFn = vi.fn(async () => growthEnabled
    ? Response.json({ enabled: true, exportImports: false })
    : new Response("404 Not Found", { status: 404 }));
  const api = createApiClient({ baseUrl, getRuntimeSlot: () => "primary", fetchFn });
  useConnection.setState({ api, runtimeSlot: "primary", authGeneration: 7 });
  await act(async () => { render(<ChatImportSection />); });
  expect(fetchFn).toHaveBeenCalledWith(`${baseUrl}/api/growth/enabled`, expect.objectContaining({ method: "GET" }));
  expect(mocks.sourcesV2).toBe(growthEnabled);
}

it("releases every late prepared preview before rejecting a stopped Settings request", async () => {
  let finish!: (response: unknown) => void;
  mocks.invoke.mockImplementation((channel: string) => channel === "runtime:chat-import-prepare"
    ? new Promise(resolve => { finish = resolve; }) : Promise.resolve({ ok: true }));
  await renderSettings(true);
  const controller = new AbortController();
  const pending = mocks.adapter!.prepare!(["source_a", "source_b"], controller.signal);
  const rejected = expect(pending).rejects.toMatchObject({ name: "AbortError" });
  controller.abort();
  finish({ status: "selected-many", selections: [{ selectionId: "preview_a" }, { selectionId: "preview_b" }], errors: [] });
  await rejected;
  expect(mocks.invoke).toHaveBeenCalledWith("runtime:chat-import-release", {
    runtimeSlot: "primary", authGeneration: 7, selectionIds: ["preview_a", "preview_b"],
  });
});

it("leaves a completed prepare response owned by its active caller", async () => {
  const response = { status: "selected-many", selections: [{ selectionId: "preview_a" }], errors: [] };
  mocks.invoke.mockResolvedValue(response);
  await renderSettings(false);
  expect(await mocks.adapter!.prepare!(["source_a"], new AbortController().signal)).toBe(response);
  expect(mocks.invoke).toHaveBeenCalledTimes(1);
});
