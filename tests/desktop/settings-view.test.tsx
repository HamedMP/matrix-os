// @vitest-environment jsdom

import React from "react";
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import SettingsView from "../../desktop/src/renderer/src/features/settings/SettingsView";
import { createApiClient } from "../../desktop/src/renderer/src/lib/api";
import { useConnection } from "../../desktop/src/renderer/src/stores/connection";
import { useUi } from "../../desktop/src/renderer/src/stores/ui";
import { useProjectLifecycle } from "../../desktop/src/renderer/src/stores/project-lifecycle";
import { resolveShortcuts } from "@matrix-os/contracts/keyboard-shortcuts";

const EMPTY_SHORTCUT_DOCUMENT = { version: 1 as const, overrides: {} };

describe("SettingsView", () => {
  beforeEach(() => {
    useUi.setState({ requestedSettingsSection: null });
    document.documentElement.removeAttribute("data-theme");
    Object.defineProperty(window, "matchMedia", {
      configurable: true,
      value: vi.fn().mockReturnValue({ matches: false }),
    });
    window.operator = {
      invoke: vi.fn((channel: string) => {
        if (channel === "state:get") return Promise.resolve({ value: { theme: "light" } });
        if (channel === "shortcuts:get") {
          return Promise.resolve({ platform: "mac", overrides: EMPTY_SHORTCUT_DOCUMENT, effective: resolveShortcuts(EMPTY_SHORTCUT_DOCUMENT, "mac") });
        }
        return Promise.resolve({});
      }),
      on: vi.fn(() => () => undefined),
    };
    useConnection.setState({
      status: "signed-in",
      handle: "operator",
      platformHost: "https://x.test",
      runtimeSlot: "primary",
      api: null,
    });
    useProjectLifecycle.setState(useProjectLifecycle.getInitialState(), true);
  });

  afterEach(() => {
    cleanup();
    vi.restoreAllMocks();
  });

  it("renders the section navigation", async () => {
    // Theme application lives in the appearance store (loaded at App boot),
    // not in SettingsView.
    render(<SettingsView />);

    await waitFor(() => expect(screen.getByRole("button", { name: "Computers" })).not.toBeNull());
    expect(screen.getByRole("heading", { name: "Agents & providers" })).not.toBeNull();
    const nav = screen.getByRole("navigation", { name: "Settings sections" });
    expect(within(nav).getAllByRole("button").map((button) => button.textContent)).toEqual([
      "Agents & providers", "AI usage", "Messaging", "Connect Apps", "App permissions", "MCPs", "Skills", "Import chats", "CLI",
      "Notifications", "Appearance", "Shortcuts", "Account", "Billing", "Organization", "Identity & personality",
      "Computers", "Schedules", "System",
    ]);
    expect(within(nav).getByRole("button", { name: "Agents & providers" }).getAttribute("aria-current")).toBe("page");
    expect(screen.queryByRole("button", { name: "Projects" })).toBeNull();
    expect(screen.queryByRole("button", { name: "Channels" })).toBeNull();
    expect(screen.getByRole("button", { name: "Agents & providers" })).not.toBeNull();
    expect(screen.getByRole("button", { name: "Identity & personality" })).not.toBeNull();
    expect(screen.queryByRole("button", { name: "Providers" })).toBeNull();
    expect(screen.queryByRole("button", { name: "Agent (Hermes)" })).toBeNull();
  });

  it.each(["https://x.test", "https://app.matrix-os.com"])("uses the authenticated %s authority for WhatsApp href and system-browser open", async (platformHost) => {
    useConnection.setState({ platformHost, api: { get: vi.fn().mockResolvedValue({ connected: false, admission: "public" }) } as never });
    render(<SettingsView section="messaging" />);
    const link = await screen.findByRole("link", {name:"Connect WhatsApp"});
    expect(screen.queryByRole("link", {name:"Add to Slack"})).toBeNull();
    expect(link.getAttribute("href")).toBe(`${platformHost}/whatsapp/connect`);
    fireEvent.click(link);
    await waitFor(() => expect(window.operator!.invoke).toHaveBeenCalledWith("shell:open-external", {url:`${platformHost}/whatsapp/connect`}));
  });

  it.each(["agent", "providers"] as const)("maps the legacy %s deep link to Agents & providers and consumes it", async (legacySection) => {
    useUi.setState({ requestedSettingsSection: legacySection });

    render(<SettingsView />);

    await waitFor(() => expect(screen.getByRole("heading", { name: "Agents & providers" })).not.toBeNull());
    expect(useUi.getState().requestedSettingsSection).toBeNull();
  });

  it.each(["agent", "providers"] as const)("normalizes the legacy %s section at the request boundary", (legacySection) => {
    useUi.getState().requestSettingsSection(legacySection);

    expect(useUi.getState().requestedSettingsSection).toBe("agents-providers");
  });

  it("opens Identity & personality as a first-class section", async () => {
    useUi.getState().requestSettingsSection("identity-personality");

    render(<SettingsView />);

    await waitFor(() => expect(screen.getByRole("heading", { name: "Identity & personality" })).not.toBeNull());
    expect(useUi.getState().requestedSettingsSection).toBeNull();
  });

  it("lists and revokes app permissions of the selected computer, and loads again after a switch", async () => {
    const computer = (name: string) => ({
      forSession() { return this; },
      get: vi.fn(async () => ({ ok: true, result: { apps: [{ app: "tools/term", name, scopes: ["terminal.control"] }] } })),
      delete: vi.fn(async () => ({ ok: true, result: null })),
    });
    const [first, second] = [computer("My Terminal"), computer("Work Terminal")];
    useConnection.setState({ api: first as never });
    render(<SettingsView section="app-permissions" />);
    expect(await screen.findByRole("button", { name: "Revoke Control your terminals for My Terminal" })).not.toBeNull();
    second.get.mockReturnValueOnce(new Promise(() => undefined));
    act(() => useConnection.setState({ api: second as never, runtimeSlot: "work" }));
    expect(screen.queryByText("My Terminal")).toBeNull();
    second.get.mockClear();
    act(() => useConnection.setState({ authGeneration: 99 }));
    fireEvent.click(await screen.findByRole("button", { name: "Revoke Control your terminals for Work Terminal" }));
    expect(await screen.findByText("No apps have permissions yet")).not.toBeNull();
    expect(second.get).toHaveBeenCalledWith("/api/app-grants");
    expect(second.delete).toHaveBeenCalledWith("/api/app-grants/tools%2Fterm/terminal.control");
    expect(first.delete).not.toHaveBeenCalled();
    // The main process saves what the owner allows, and tells this window.
    const granted = vi.mocked(window.operator.on).mock.calls.filter(([channel]) => channel === "app:permission-granted").at(-1);
    act(() => granted![1]({}));
    expect(await screen.findByRole("button", { name: "Revoke Control your terminals for Work Terminal" })).not.toBeNull();
  });

  it("sends each permission request for the computer its list came from", async () => {
    const sent: { method: string; url: string; session: string | null }[] = [];
    const api = createApiClient({ baseUrl: "https://x.test", getRuntimeSlot: () => useConnection.getState().runtimeSlot, fetchFn: async (url, init) => {
      const session = new Headers(init?.headers).get("X-Matrix-Session");
      sent.push({ method: init!.method!, url: String(url), session });
      return Response.json({ ok: true, result: { apps: [{ app: "term", name: "My Terminal", scopes: ["terminal.control"] }] } });
    } });
    useConnection.setState({ api, authGeneration: 4, runtimeSlot: "work" });
    render(<SettingsView section="app-permissions" />);
    fireEvent.click(await screen.findByRole("button", { name: "Revoke Control your terminals for My Terminal" }));
    await waitFor(() => expect(sent).toHaveLength(2));
    // The main process cancels a request whose session is no longer the current one.
    expect(sent.map(({ method, session }) => [method, session])).toEqual([["GET", '[4,"work"]'], ["DELETE", '[4,"work"]']]);
    expect(sent.every(({ url }) => url.includes("work"))).toBe(true);
  });

  it("keeps the selected navigation highlight in sync with the visible section", () => {
    render(<SettingsView />);
    const providers = screen.getByRole("button", { name: "Agents & providers" });
    const services = screen.getByRole("button", { name: "Connect Apps" });

    fireEvent.click(providers);
    expect(providers.classList.contains("bg-[var(--sidebar-accent)]")).toBe(true);

    fireEvent.click(services);
    expect(services.classList.contains("bg-[var(--sidebar-accent)]")).toBe(true);
    expect(providers.classList.contains("bg-[var(--sidebar-accent)]")).toBe(false);
  });

  it("uses the shared runtime-scoped Agents & providers settings surface", async () => {
    render(<SettingsView />);
    fireEvent.click(screen.getByRole("button", { name: "Agents & providers" }));

    await waitFor(() => expect(screen.getByText("Loading provider settings")).not.toBeNull());
    expect(document.querySelector(".matrix-agents-providers")).not.toBeNull();
    expect(document.querySelector('[data-settings-adapter="agents-providers-legacy"]')).toBeNull();
  });

  it("groups services, MCPs, skills, and CLI under Integrations", () => {
    render(<SettingsView />);
    const sidebar = screen.getByRole("navigation", { name: "Settings sections" });
    const integrationGroup = screen.getByText("Integrations");
    const machineGroup = screen.getByText("Machine");

    expect(integrationGroup).not.toBeNull();
    expect(integrationGroup.compareDocumentPosition(machineGroup) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(screen.getByRole("button", { name: "Connect Apps" })).not.toBeNull();
    expect(screen.getByRole("button", { name: "MCPs" })).not.toBeNull();
    expect(screen.getByRole("button", { name: "Skills" })).not.toBeNull();
    expect(screen.getByRole("button", { name: "CLI" })).not.toBeNull();
    expect(sidebar.textContent).not.toContain("Integration categories");
  });

  it("can render its section content without owning the sidebar navigation", async () => {
    const { default: SettingsView } = await import("../../desktop/src/renderer/src/features/settings/SettingsView");

    render(<SettingsView section="account" onSectionChange={() => {}} />);

    expect(screen.queryByRole("button", { name: "Account" })).toBeNull();
    expect(screen.getByRole("heading", { name: "Account" })).not.toBeNull();
  });

  it("ignores unknown requested sections", async () => {
    useUi.getState().requestSettingsSection("not-a-section");

    render(<SettingsView />);

    await waitFor(() => expect(useUi.getState().requestedSettingsSection).toBeNull());
    expect(screen.getByRole("heading", { name: "Agents & providers" })).not.toBeNull();
  });

  it("opens the Shortcuts section from the You group in Electron Settings", async () => {
    render(<SettingsView />);
    fireEvent.click(screen.getByRole("button", { name: "Shortcuts" }));
    expect(await screen.findByRole("heading", { name: "Shortcuts" })).toBeTruthy();
    const row = await screen.findByRole("group", { name: "Next app" });
    expect(within(row).getByRole("group", { name: "Control Tab" }).textContent).toBe("⌃⇥");
  });
});

it("opens the shared AI usage panel from Electron Settings", async () => {
  render(<SettingsView />);
  fireEvent.click(screen.getByRole("button", { name: "AI usage" }));
  expect(await screen.findByRole("heading", { name: "AI usage" })).toBeTruthy();
  expect(screen.getByRole("button",{name:"Refresh usage"})).toBeTruthy();
  expect(screen.queryByLabelText("Choose usage files")).toBeNull();
});
