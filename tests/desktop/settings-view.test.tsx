// @vitest-environment jsdom

import React from "react";
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import SettingsView from "../../desktop/src/renderer/src/features/settings/SettingsView";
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
      "Agents & providers", "AI usage", "Messaging", "Connect Apps", "MCPs", "Skills", "Import chats", "CLI",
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

  it.each(["https://x.test", "https://app.matrix-os.com"])("uses the authenticated %s authority for Slack and WhatsApp links and system-browser open", async (platformHost) => {
    useConnection.setState({ platformHost, api: { get: vi.fn().mockResolvedValue({ connected: false, admission: "public" }) } as never });
    render(<SettingsView section="messaging" />);
    const link = await screen.findByRole("link", {name:"Connect WhatsApp"});
    const slack = screen.getByRole("link", { name: "Add to Slack" });
    expect(slack.getAttribute("href")).toBe(`${platformHost}/slack/install`);
    fireEvent.click(slack);
    await waitFor(() => expect(window.operator!.invoke).toHaveBeenCalledWith("shell:open-external", { url: `${platformHost}/slack/install` }));
    expect(link.getAttribute("href")).toBe(`${platformHost}/whatsapp/connect`);
    fireEvent.click(link);
    await waitFor(() => expect(window.operator!.invoke).toHaveBeenCalledWith("shell:open-external", {url:`${platformHost}/whatsapp/connect`}));
  });

  it("opens Slack in the selected private Preview and leaves WhatsApp on the authenticated host", async () => {
    const platformHost = "https://app.matrix-os.com";
    const handle = "pv-2275-abcdef01";
    useConnection.setState({
      handle, runtimeSlot: handle, platformHost,
      api: { get: vi.fn().mockResolvedValue({ connected: false, admission: "public" }) } as never,
    });
    render(<SettingsView section="messaging" />);
    const slack = await screen.findByRole("link", { name: "Add to Slack" });
    const url = `${platformHost}/vm/${handle}/slack/install`;
    expect(slack.getAttribute("href")).toBe(url);
    fireEvent.click(slack);
    await waitFor(() => expect(window.operator!.invoke).toHaveBeenCalledWith("shell:open-external", { url }));
    expect(screen.getByText(/This preview cannot install Slack for your company/)).not.toBeNull();
    expect(screen.queryByText(/An administrator installs the app/)).toBeNull();
    const whatsapp = await screen.findByRole("link", { name: "Connect WhatsApp" });
    expect(whatsapp.getAttribute("href")).toBe(`${platformHost}/whatsapp/connect`);
  });

  it("keeps the hosted installer for a primary account whose name starts with pv-", async () => {
    useConnection.setState({ handle: "pv-team", runtimeSlot: "primary", platformHost: "https://app.matrix-os.com" });
    render(<SettingsView section="messaging" />);
    const control = await screen.findByRole("link", { name: "Add to Slack" });
    expect(control.getAttribute("href")).toBe("https://app.matrix-os.com/slack/install");
    expect(screen.getByText(/An administrator installs the app/)).not.toBeNull();
  });

  it("refuses to send a malformed private Preview handle to either installer", async () => {
    useConnection.setState({ handle: "pv-2275-abcdef01", runtimeSlot: "pv-2275-abcdef01/../other" });
    render(<SettingsView section="messaging" />);
    const control = await screen.findByRole("button", { name: "Add to Slack" });
    expect(control.hasAttribute("disabled")).toBe(true);
    expect(screen.queryByRole("link", { name: "Add to Slack" })).toBeNull();
    fireEvent.click(control);
    expect(window.operator!.invoke).not.toHaveBeenCalledWith("shell:open-external", expect.anything());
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
