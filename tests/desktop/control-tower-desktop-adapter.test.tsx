// @vitest-environment jsdom

import React from "react";
import { act, cleanup, render, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { ControlTowerProps } from "@matrix-os/ui/control-tower";
import { createFixtureControlTowerClient } from "../../packages/ui/src/control-tower/fixture-client";
import { DesktopControlTower } from "@desktop/renderer/src/features/control-tower/DesktopControlTower";
import { useDesktopCompanyDriveChatDraft } from "@desktop/renderer/src/stores/company-drive-chat-draft";
import { useConnection } from "@desktop/renderer/src/stores/connection";
import { useTabs } from "@desktop/renderer/src/stores/tabs";
import type { ApiClient } from "@desktop/renderer/src/lib/api";

const captured = vi.hoisted(() => ({ props: null as null | ControlTowerProps }));
vi.mock("@matrix-os/ui/control-tower", async (importOriginal) => ({
  ...await importOriginal<typeof import("@matrix-os/ui/control-tower")>(),
  ControlTower: (props: ControlTowerProps) => { captured.props = props; return null; },
}));

const BASE = "https://app.matrix-os.com";

async function signedIn() {
  const detail = await createFixtureControlTowerClient().getRun("run_fixture1");
  const fetchGateway = vi.fn(async (url: string) => new Response(JSON.stringify(url.includes("/api/factory/runs/run_fixture1") ? detail : {}), { status: 200 }));
  const api = { baseUrl: BASE, forRuntime: () => ({ fetchGateway }) } as unknown as ApiClient;
  useConnection.setState({ api, userId: "user_1", handle: "hamed", runtimeSlot: "primary" });
}

afterEach(() => {
  cleanup();
  captured.props = null;
  useConnection.setState(useConnection.getInitialState(), true);
  useTabs.setState(useTabs.getInitialState(), true);
  useDesktopCompanyDriveChatDraft.setState({ request: null });
});

// Fault detected: Electron Desktop dropped Control Tower's starting request on Open Chat /
// Edit in Chat, and had no Open card action, unlike Web Desktop and Web Canvas.
describe("Electron Desktop Control Tower adapter", () => {
  it("opens a Chat draft carrying Control Tower's starting request", async () => {
    await signedIn();
    render(<DesktopControlTower />);
    act(() => { captured.props!.onOpenChat!("Design a factory for matrix-os"); });
    expect(useDesktopCompanyDriveChatDraft.getState().request).toMatchObject({ text: "Design a factory for matrix-os", reference: null });
    const tab = useTabs.getState().tabs.find((item) => item.id === useDesktopCompanyDriveChatDraft.getState().request?.tabId);
    expect(tab).toMatchObject({ kind: "work", workRoute: "chat", chatView: "draft" });
  });

  it("Open card opens the run's card chat conversation", async () => {
    await signedIn();
    render(<DesktopControlTower />);
    expect(captured.props!.onOpenCard).toBeTypeOf("function");
    const run = (await createFixtureControlTowerClient().getRun("run_fixture1")).run;
    act(() => { captured.props!.onOpenCard!(run); });
    await waitFor(() => expect(useTabs.getState().tabs.some((tab) => tab.kind === "work" && tab.chatId === "chat_fixture41"
      && tab.chatView === "conversation")).toBe(true));
  });
});
