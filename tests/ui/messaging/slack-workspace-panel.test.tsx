// @vitest-environment jsdom
/**
 * Spec 2795 B1, Figma 42.2. Outcomes: an admin's toggle paints at once and is saved with the
 * server revision; a conflicting write keeps the admin's value next to Keep mine / Use theirs;
 * members see read-only state; empty and error are designed states; the panel hides while off.
 */
import React from "react";
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { SlackRouteSettings } from "@matrix-os/contracts";
import { SlackWorkspacePanel, linkedPeopleLine } from "../../../packages/ui/src/messaging/slack/SlackWorkspacePanel";
import { createMessagingClient, MessagingRequestError, type MessagingTransport } from "../../../packages/ui/src/messaging/messaging-client";

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});
const workspace = { teamId: "T123", teamName: "finna.ai", state: "active", installedAt: "2026-12-07T10:00:00.000Z", linkedPeople: 34, checkedAt: "2026-12-08T01:00:00.000Z" };
const settings = (overrides: Partial<SlackRouteSettings> = {}): SlackRouteSettings => ({
  routes: { dm: false, bound: false, unbound: false, rabbit: false }, connectDm: true, revision: 1, updatedAt: null, guests: "denied", canEdit: true, ...overrides });

function transport(routes: () => unknown, put: (body: unknown) => Promise<unknown>, list: unknown = { workspaces: [workspace] }): MessagingTransport {
  return { get: vi.fn(async (path: string) => path.endsWith("/routes") ? routes() : list), put: vi.fn(async (_path: string, body: unknown) => put(body)),
    post: vi.fn(), delete: vi.fn() };
}
const flush = () => act(async () => { await new Promise((resolve) => setTimeout(resolve, 0)); });

describe("SlackWorkspacePanel (42.2)", () => {
  it("moves between Workspace, Channels, and Spend from the keyboard", async () => {
    // jsdom omits CSS.escape; the three fixed tab IDs need no escaping.
    vi.stubGlobal("CSS", { escape: (value: "workspace" | "channels" | "spend") => value });
    const t = transport(() => settings(), async () => settings());
    const getWorkspace = t.get;
    t.get = async (target) => {
      const path = target.split("?")[0];
      if (path.endsWith("/channels")) {
        return { channels: [], canEdit: true, checkedAt: workspace.checkedAt, nextCursor: null };
      }
      if (path.endsWith("/spend")) {
        return { month: "2026-12", months: ["2026-12"], rows: [], canEdit: true, checkedAt: workspace.checkedAt, nextCursor: null,
          policy: { defaultCapMicrousd: 20_000_000, requestCeilingMicrousd: 2_000_000, atCapAction: "refuse", revision: 1 } };
      }
      return getWorkspace(target);
    };
    render(<SlackWorkspacePanel client={createMessagingClient(t)} />);

    const workspaceTab = await screen.findByRole("tab", { name: "Workspace", selected: true });
    const channelsTab = screen.getByRole("tab", { name: "Channels", selected: false });
    const spendTab = screen.getByRole("tab", { name: "Spend", selected: false });
    expect(channelsTab.tabIndex).toBe(-1);
    expect(spendTab.tabIndex).toBe(-1);

    fireEvent.keyDown(workspaceTab, { key: "ArrowRight" });
    expect(screen.getByRole("tab", { name: "Channels", selected: true })).toBe(channelsTab);
    await screen.findByText(/Matrix isn't in any channel yet/);
    await waitFor(() => expect(document.activeElement).toBe(channelsTab));
    fireEvent.keyDown(channelsTab, { key: "ArrowRight" });
    expect(screen.getByRole("tab", { name: "Spend", selected: true })).toBe(spendTab);
    await screen.findByText(/No Slack requests in December 2026 yet/);
    await waitFor(() => expect(document.activeElement).toBe(spendTab));
  });

  it("toggles a route optimistically and saves against the current revision", async () => {
    let release!: (value: unknown) => void;
    const t = transport(() => settings(), () => new Promise((resolve) => { release = resolve; }));
    render(<SlackWorkspacePanel client={createMessagingClient(t)} />);
    await flush();
    const dm = screen.getByRole("switch", { name: "DMs run on the person's own computer" });
    expect(dm.getAttribute("aria-checked")).toBe("false");
    fireEvent.click(dm);
    // Paints before the server answers.
    expect(dm.getAttribute("aria-checked")).toBe("true");
    expect(t.put).toHaveBeenCalledWith("/api/slack/workspaces/T123/routes", { routes: { dm: true, bound: false, unbound: false, rabbit: false }, connectDm: true, baseRevision: 1 });
    await act(async () => { release(settings({ routes: { dm: true, bound: false, unbound: false, rabbit: false }, revision: 2 })); });
    expect(screen.getByRole("switch", { name: "DMs run on the person's own computer" }).getAttribute("aria-checked")).toBe("true");
  });

  it("lets a member of several workspaces manage each one (Greptile #4144)", async () => {
    const second = { ...workspace, teamId: "T456", teamName: "acme" };
    const t = transport(() => settings(), async () => settings(), { workspaces: [workspace, second] });
    render(<SlackWorkspacePanel client={createMessagingClient(t)} />);
    await flush();
    expect(screen.getByRole("button", { name: "finna.ai" }).getAttribute("aria-pressed")).toBe("true");
    fireEvent.click(screen.getByRole("button", { name: "acme" }));
    await flush();
    expect(t.get).toHaveBeenCalledWith("/api/slack/workspaces/T456/routes");
    expect(screen.getByRole("button", { name: "acme" }).getAttribute("aria-pressed")).toBe("true");
  });

  it("keeps the user's value on a conflict and offers keep mine / use theirs", async () => {
    let current = settings();
    const t = transport(() => current, async () => { current = settings({ connectDm: false, revision: 5 }); throw new MessagingRequestError(409); });
    render(<SlackWorkspacePanel client={createMessagingClient(t)} />);
    await flush();
    fireEvent.click(screen.getByRole("switch", { name: "Bound channels run on the project's computer" }));
    await flush();
    expect(screen.getByRole("alert").textContent).toContain("Changed elsewhere");
    expect(screen.getByRole("switch", { name: "Bound channels run on the project's computer" }).getAttribute("aria-checked")).toBe("true");
    fireEvent.click(screen.getByRole("button", { name: "Use theirs" }));
    expect(screen.getByRole("switch", { name: "Connect DM for unlinked people" }).getAttribute("aria-checked")).toBe("false");
    expect(screen.getByRole("switch", { name: "Bound channels run on the project's computer" }).getAttribute("aria-checked")).toBe("false");
  });

  it("shows members read-only state and keeps routes 3 and 4 off until they exist", async () => {
    render(<SlackWorkspacePanel client={createMessagingClient(transport(() => settings({ canEdit: false }), async () => ({})))} />);
    await flush();
    expect(screen.getByText("Only org admins can change these settings.")).toBeTruthy();
    for (const toggle of screen.getAllByRole("switch")) expect((toggle as HTMLButtonElement).disabled).toBe(true);
  });

  it("renders empty, error and off as designed states", async () => {
    const { unmount } = render(<SlackWorkspacePanel client={createMessagingClient(transport(() => settings(), async () => ({}), { workspaces: [] }))} />);
    await flush();
    expect(screen.getByText(/Slack isn't installed for your organization yet/)).toBeTruthy();
    unmount();
    const failing: MessagingTransport = { get: async () => { throw new MessagingRequestError(500); }, put: async () => ({}), post: async () => ({}), delete: async () => undefined };
    const second = render(<SlackWorkspacePanel client={createMessagingClient(failing)} />);
    await flush();
    expect(screen.getByRole("alert").textContent).toContain("unavailable");
    second.unmount();
    const off: MessagingTransport = { get: async () => { throw new MessagingRequestError(503); }, put: async () => ({}), post: async () => ({}), delete: async () => undefined };
    const { container } = render(<SlackWorkspacePanel client={createMessagingClient(off)} />);
    await flush();
    expect(container.textContent).toBe("");
  });

  it("never claims everyone is linked when no one is", () => {
    expect(linkedPeopleLine(0)).toBe("No members yet");
    expect(linkedPeopleLine(34)).toBe("34 people linked to Matrix accounts");
  });
});
