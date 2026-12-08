// @vitest-environment jsdom
/**
 * Spec 2795 B1, Figma 42.2. Outcomes: an admin's toggle paints at once and is saved with the
 * server revision; a conflicting write keeps the admin's value next to Keep mine / Use theirs;
 * members see read-only state; empty and error are designed states; the panel hides while off.
 */
import React from "react";
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { SlackRouteSettings } from "@matrix-os/contracts";
import { SlackWorkspacePanel, linkedPeopleLine } from "../../../packages/ui/src/messaging/slack/SlackWorkspacePanel";
import { createMessagingClient, MessagingRequestError, type MessagingTransport } from "../../../packages/ui/src/messaging/messaging-client";

afterEach(cleanup);
const workspace = { teamId: "T123", organizationId: "org_company", teamName: "finna.ai", state: "active", installedAt: "2026-12-07T10:00:00.000Z", linkedPeople: 34, checkedAt: "2026-12-08T01:00:00.000Z" };
const settings = (overrides: Partial<SlackRouteSettings> = {}): SlackRouteSettings => ({
  routes: { dm: false, bound: false, unbound: false, rabbit: false }, connectDm: true, generation: 4, revision: 1, updatedAt: null, guests: "denied", canEdit: true, ...overrides });

function transport(routes: () => unknown, put: (body: unknown) => Promise<unknown>, list: unknown = { workspaces: [workspace] }): MessagingTransport {
  return { get: vi.fn(async (path: string) => {
    if (path === "/api/organizations") return { complete: true, organizations: [] };
    return path.endsWith("/routes") ? routes() : list;
  }), put: vi.fn(async (_path: string, body: unknown) => put(body)),
    post: vi.fn(), delete: vi.fn() };
}
const flush = () => act(async () => { await new Promise((resolve) => setTimeout(resolve, 0)); });

describe("SlackWorkspacePanel (42.2)", () => {
  it("uses the current workspace's organization to start Slack reinstallation", async () => {
    const url = "https://slack.com/oauth/v2/authorize?state=installation";
    const open = vi.fn();
    const t = transport(() => settings(), async () => ({}));
    t.post = vi.fn(async () => ({ url }));
    render(<SlackWorkspacePanel client={createMessagingClient(t)} onOpen={open} />);
    await flush();
    fireEvent.click(screen.getByRole("button", { name: "Reinstall Slack" }));
    await flush();
    expect(t.post).toHaveBeenCalledWith("/api/slack/install", { organizationId: "org_company" });
    fireEvent.click(screen.getByRole("link", { name: "Continue to Slack" }));
    expect(open).toHaveBeenCalledWith(url);
  });

  it("offers initial installation only for organizations the current user administers", async () => {
    const organization = { organizationId: "org_company", name: "Finna", slug: "finna", role: "org:admin", membershipEpoch: 0, memberCount: 2, aiSubmission: "members" };
    const t = transport(() => settings(), async () => ({}), { workspaces: [] });
    t.get = vi.fn(async (path) => path === "/api/organizations"
      ? { complete: true, organizations: [organization, { ...organization, organizationId: "org_other", name: "Other", role: "org:member" }] }
      : { workspaces: [] });
    t.post = vi.fn(async () => ({ url: "https://slack.com/oauth/v2/authorize?state=installation" }));
    render(<SlackWorkspacePanel client={createMessagingClient(t)} />);
    await flush();
    fireEvent.click(screen.getByRole("button", { name: "Install Slack" }));
    await flush();
    expect(t.post).toHaveBeenCalledWith("/api/slack/install", { organizationId: "org_company" });
    expect(screen.queryByText("Other")).toBeNull();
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
    expect(t.put).toHaveBeenCalledWith("/api/slack/workspaces/T123/routes", { routes: { dm: true, bound: false, unbound: false, rabbit: false }, connectDm: true, generation: 4, baseRevision: 1 });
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

  it("requires the admin to load the new settings before writing to a replacement installation", async () => {
    let current = settings();
    const t = transport(() => current, async () => {
      current = settings({ generation: 6, revision: 1 });
      throw new MessagingRequestError(409);
    });
    render(<SlackWorkspacePanel client={createMessagingClient(t)} />);
    await flush();
    const dm = screen.getByRole<HTMLButtonElement>("switch", { name: "DMs run on the person's own computer" });
    fireEvent.click(dm);
    await flush();
    expect(screen.getByRole("alert").textContent).toContain("Slack was reinstalled");
    expect(dm.disabled).toBe(true);
    expect(screen.queryByRole("button", { name: "Keep mine" })).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Use theirs" }));
    expect(dm.disabled).toBe(false);
    expect(dm.getAttribute("aria-checked")).toBe("false");
  });

  it("shows members read-only state and keeps routes 3 and 4 off until they exist", async () => {
    render(<SlackWorkspacePanel client={createMessagingClient(transport(() => settings({ canEdit: false }), async () => ({})))} />);
    await flush();
    expect(screen.getByText("Only org admins can change these settings.")).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Reinstall Slack" })).toBeNull();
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
