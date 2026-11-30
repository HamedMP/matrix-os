// @vitest-environment jsdom

import React from "react";
import { act, cleanup, render, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { ControlTowerProps } from "@matrix-os/ui/control-tower";
import { createFixtureControlTowerClient } from "../../packages/ui/src/control-tower/fixture-client";
import { createDesktopControlTowerClient, DesktopControlTower } from "@desktop/renderer/src/features/control-tower/DesktopControlTower";
import { CONTROL_TOWER_DESKTOP_APP } from "@desktop/renderer/src/features/desktop-shell/desktop-apps";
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
  vi.restoreAllMocks();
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

  // Fault detected: with an employee's computer selected, Open Chat / Edit in Chat opened the
  // draft on the employee computer, whose Chat cannot change the main computer's factory.
  it("switches to the main computer before opening the Chat draft", async () => {
    await signedIn();
    const selectRuntime = vi.fn(async (slot: string) => { useConnection.setState({ runtimeSlot: slot }); });
    useConnection.setState({ runtimeSlot: "factory-ada", selectRuntime });
    render(<DesktopControlTower />);
    act(() => { captured.props!.onOpenChat!("Change the engineer role: "); });
    await waitFor(() => expect(useDesktopCompanyDriveChatDraft.getState().request).toMatchObject({ text: "Change the engineer role: " }));
    expect(selectRuntime).toHaveBeenCalledWith("primary");
    expect(JSON.parse(useDesktopCompanyDriveChatDraft.getState().request!.identity)[2]).toBe("primary");
  });

  it("opens no Chat draft when switching to the main computer fails", async () => {
    await signedIn();
    const selectRuntime = vi.fn(async () => { throw new Error("switch failed"); });
    useConnection.setState({ runtimeSlot: "factory-ada", selectRuntime });
    vi.spyOn(console, "warn").mockImplementation(() => undefined);
    render(<DesktopControlTower />);
    act(() => { captured.props!.onOpenChat!("Change the engineer role: "); });
    await waitFor(() => expect(selectRuntime).toHaveBeenCalledWith("primary"));
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(useDesktopCompanyDriveChatDraft.getState().request).toBeNull();
    expect(useTabs.getState().tabs.some((tab) => tab.kind === "work" && tab.workRoute === "chat")).toBe(false);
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
  // Fault detected: with an employee's computer selected, Open card opened the main
  // computer's card chat through the employee computer's Chat, which cannot load it.
  it("switches to the main computer before opening the card chat", async () => {
    await signedIn();
    const selectRuntime = vi.fn(async (slot: string) => { useConnection.setState({ runtimeSlot: slot }); });
    useConnection.setState({ runtimeSlot: "factory-ada", selectRuntime });
    render(<DesktopControlTower />);
    const run = (await createFixtureControlTowerClient().getRun("run_fixture1")).run;
    const openTab = vi.spyOn(useTabs.getState(), "openTab");
    act(() => { captured.props!.onOpenCard!(run); });
    await waitFor(() => expect(useTabs.getState().tabs.some((tab) => tab.kind === "work" && tab.chatId === "chat_fixture41")).toBe(true));
    expect(selectRuntime).toHaveBeenCalledWith("primary");
    expect(selectRuntime.mock.invocationCallOrder[0]!).toBeLessThan(openTab.mock.invocationCallOrder[0]!);
  });

  it("opens nothing when switching to the main computer fails", async () => {
    await signedIn();
    const selectRuntime = vi.fn(async () => { throw new Error("switch failed"); });
    useConnection.setState({ runtimeSlot: "factory-ada", selectRuntime });
    vi.spyOn(console, "warn").mockImplementation(() => undefined);
    render(<DesktopControlTower />);
    const run = (await createFixtureControlTowerClient().getRun("run_fixture1")).run;
    act(() => { captured.props!.onOpenCard!(run); });
    await waitFor(() => expect(selectRuntime).toHaveBeenCalledWith("primary"));
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(useTabs.getState().tabs.some((tab) => tab.kind === "work" && tab.chatId === "chat_fixture41")).toBe(false);
  });
});

const STATUS = { available: true, code: null, role: "owner", localMode: false, integrations: { github: true, linear: true, slack: true } };

function fakeApi() {
  const fetchGateway = vi.fn(async (url: string) => new Response(JSON.stringify(url.endsWith("/api/auth/factory/computers")
    ? { machineId: "m_1", runtimeSlot: "factory-ada", status: "provisioning", duplicate: false }
    : url.endsWith("/api/factory/employees") ? { employee: null } : STATUS), { status: 200 }));
  const forRuntime = vi.fn(() => ({ fetchGateway }) as unknown as ApiClient);
  return { api: { baseUrl: BASE, forRuntime } as unknown as ApiClient, forRuntime, fetchGateway };
}

describe("Electron Desktop Control Tower client", () => {
  it("is offered as the canonical built-in path with the shipped icon", () => {
    expect(CONTROL_TOWER_DESKTOP_APP).toMatchObject({ path: "__control-tower__", name: "Control Tower" });
    expect(CONTROL_TOWER_DESKTOP_APP.iconUrl).toMatch(/control-tower|^data:image\/svg/);
  });

  it("talks to the main computer whichever computer is selected", async () => {
    const { api, forRuntime, fetchGateway } = fakeApi();
    const client = createDesktopControlTowerClient(api, { handle: "hamed", runtimeSlot: "primary" });
    await expect(client.getStatus()).resolves.toMatchObject({ role: "owner" });
    expect(forRuntime).toHaveBeenCalledWith("primary");
    expect(fetchGateway.mock.calls[0]![0]).toBe(`${BASE}/api/factory/status`);
  });

  // Fault detected: after switching Electron Desktop to an employee's computer, the bearer is bound
  // to that employee, so an unrouted primary request reached the employee instead of the coordinator.
  it("pins coordinator calls to the main computer's explicit route while an employee computer is selected", async () => {
    const { api, fetchGateway } = fakeApi();
    const client = createDesktopControlTowerClient(api, { handle: "hamed", runtimeSlot: "factory-ada" });
    await expect(client.getStatus()).resolves.toMatchObject({ role: "owner" });
    expect(fetchGateway.mock.calls[0]![0]).toBe(`${BASE}/vm/hamed/~runtime/primary/api/factory/status`);
  });

  it("provisions through the platform with the injected device credential, not a cookie", async () => {
    const { api, fetchGateway } = fakeApi();
    const client = createDesktopControlTowerClient(api, { handle: "hamed", runtimeSlot: "factory-ada" });
    // The fake gateway answers the registration with an invalid body, so the hire itself is refused after provisioning.
    await expect(client.hireEmployee({ name: "Ada", accessSource: "own_login", roles: [{ roleId: "engineer" }] })).rejects.toMatchObject({ name: "ControlTowerRequestError" });
    const [url, init] = fetchGateway.mock.calls[0]! as unknown as [string, RequestInit];
    expect(url).toBe(`${BASE}/api/auth/factory/computers`);
    expect(init.credentials).toBeUndefined();
    expect(new Headers(init.headers).get("authorization")).toBeNull();
  });
});
