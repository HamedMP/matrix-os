// @vitest-environment jsdom
import React from "react";
import type { TeamTerminalOwnerEntry } from "@matrix-os/contracts";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { StudioWebTerminalSharing } from "../../shell/src/components/terminal/TerminalSharing";
import { StudioDesktopTerminalSharing } from "../../desktop/src/renderer/src/features/terminal/DesktopTerminalSharing";

const fixture = vi.hoisted(() => ({
  api: { get: vi.fn(), post: vi.fn(), put: vi.fn(), patch: vi.fn(), direct: { request: vi.fn() } },
  ownerEntries: {} as Record<string, TeamTerminalOwnerEntry>,
  runtimeId: "vps:11111111-1111-4111-8111-111111111111",
  organization: { status: "member", organizationId: "org_acme" },
}));
vi.mock("@matrix-os/ui", async () => ({ ...await import("../../packages/ui/src/collaboration/StudioTerminalShareButton") }));
vi.mock("@/hooks/useBrowserOrigin", () => ({ useBrowserOrigin: () => "https://app.test" }));
vi.mock("@/lib/shell-auth-identity", () => ({ useShellAuthIdentity: () => ({ userId: "user_owner" }) }));
vi.mock("@/lib/gateway", () => ({}));
vi.mock("@/lib/collaboration", () => ({}));
vi.mock("@/lib/collaboration-organization", () => ({ useShellCollaborationApi: () => fixture.api }));
vi.mock("@/lib/collaboration-organization-state", () => ({ useCollaborationOrganization: () => fixture.organization }));
const fakeEventStore = vi.hoisted(() => ({
  useTerminalAgentEvents: (select: (state: { team: Record<string, TeamTerminalOwnerEntry> }) => unknown) =>
    select({ team: fixture.ownerEntries }),
}));
vi.mock("@/stores/terminal-agent-events", () => fakeEventStore);
vi.mock("../../desktop/src/renderer/src/stores/terminal-agent-events", () => fakeEventStore);
vi.mock("../../desktop/src/renderer/src/stores/connection", () => ({
  useConnection: (select: (state: object) => unknown) => select({
    ...fixture.organization, organizationStatus: fixture.organization.status,
    userId: "user_owner", platformHost: "https://app.test", api: fixture.api,
  }),
}));
vi.mock("../../desktop/src/renderer/src/features/collaboration/DesktopCollaborationOrganization", () => ({
  useDesktopCollaborationApi: () => fixture.api,
}));
vi.mock("../../desktop/src/renderer/src/features/collaboration/useCollaborationRuntime", () => ({
  useCollaborationRuntimeId: () => fixture.runtimeId,
}));

const tab = {
  terminalId: `tws_${"d".repeat(32)}:tt_${"b".repeat(32)}`,
  version: `ti_${"a".repeat(32)}`, name: "Build logs", computerName: "Main Computer",
};
const scopeId = "10000000-0000-4000-8000-000000000001";
const scopeRoute = `/api/collaboration/scopes/${scopeId}`;
const preflightRoute = `/api/collaboration/runtimes/${encodeURIComponent(fixture.runtimeId)}/scopes/preflight`;
const scope = {
  id: scopeId, ownerId: "user_owner", organizationId: "org_acme", kind: "terminal", resourceId: tab.terminalId,
  lifecycle: "shared", membershipMode: "direct", revision: "4", role: "owner", authEpoch: "1",
  authorityGeneration: "1", capabilities: { read: true, discuss: true, manageMembers: true, requestAi: false },
};
const grant = {
  id: "20000000-0000-4000-8000-000000000001", scopeId, organizationId: "org_acme",
  state: "pending", policyVersion: "preset-v1", revision: "2",
  createdAt: "2026-11-24T10:00:00.000Z", updatedAt: "2026-11-24T10:00:00.000Z",
};

beforeEach(() => {
  vi.resetAllMocks();
  fixture.ownerEntries = {};
  let grants: object[] = [];
  fixture.api.get.mockImplementation(async (path: string) => {
    if (path === "/api/organizations") return { complete: true, organizations: [
      { organizationId: "org_acme", name: "Acme", slug: "acme", role: "org:admin", memberCount: 2,
        aiSubmission: "members", membershipEpoch: 1 },
    ] };
    if (path === "/api/organizations/org_acme/members") return { members: [
      { actorId: "user_riley", displayName: "Riley Hart", role: "org:member", joinedAt: "2026-11-24T10:00:00.000Z" },
      { actorId: "user_morgan", displayName: "Morgan Bell", role: "org:member", joinedAt: "2026-11-24T10:00:00.000Z" },
    ] };
    if (path === scopeRoute) return scope;
    if (path === `${scopeRoute}/grants`) return grants;
    throw new Error(`Unexpected GET ${path}`);
  });
  fixture.api.patch.mockResolvedValue({ contributorControl: true });
  fixture.api.post.mockImplementation(async (path: string, body: { audience: object; preset: string }) => {
    if (path === preflightRoute) return { eligible: true, resourceRevision: "4", confirmationToken: "c".repeat(64), existingScopeId: scopeId, existingLifecycle: "shared" };
    if (path === `${scopeRoute}/grants`) {
      const row = { ...grant, audience: body.audience, preset: body.preset };
      grants = [row];
      return row;
    }
    throw new Error(`Unexpected POST ${path}`);
  });
});
afterEach(cleanup);

const ownerIncarnation = `terminal-${"1".repeat(32)}`;
const ownerTarget = { actorId: "user_owner", runtimeId: fixture.runtimeId, organizationId: "org_acme" };

function ownerPresence(inputMode: TeamTerminalOwnerEntry["inputMode"] = "shared") {
  const [workspaceId, tabId] = tab.terminalId.split(":");
  fixture.ownerEntries[tab.terminalId] = {
    scopeId, ref: { workspaceId: workspaceId!, tabId: tabId! }, inputMode,
    participants: [{ actorId: "user_riley", displayName: "Riley Hart", role: "editor", connections: 1 }],
    marks: [],
  };
}

describe("control from the owner's original Studio pane", () => {
  it.each([
    ["Web", () => <StudioWebTerminalSharing {...tab} runtimeId={fixture.runtimeId} />],
    ["Electron", () => <StudioDesktopTerminalSharing {...tab} />],
  ] as const)("%s verifies and changes input for the exact shared pane", async (_host, mount) => {
    ownerPresence();
    fixture.api.direct.request.mockImplementation(async (_scopeId, method, _path, action) => method === "GET"
      ? { scopeId, incarnation: ownerIncarnation, terminalName: tab.name, owner: { actorId: ownerTarget.actorId, displayName: "Owner" },
        role: "owner", status: "active", inputMode: fixture.ownerEntries[tab.terminalId]!.inputMode }
      : { scopeId, incarnation: ownerIncarnation, inputMode: action.mode });
    const pane = render(mount());
    expect(screen.getByText("1 here")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Take control" }));
    const verify = { kind: "terminal", resourceId: tab.terminalId, expectedTerminalIncarnation: tab.version, organizationId: "org_acme" };
    await waitFor(() => expect(fixture.api.post).toHaveBeenCalledExactlyOnceWith(preflightRoute, verify));
    await waitFor(() => expect(fixture.api.direct.request).toHaveBeenNthCalledWith(2, scopeId, "POST", `${scopeRoute}/terminal/actions`,
      expect.objectContaining({ type: "input_mode", mode: "owner", incarnation: ownerIncarnation }), undefined, undefined, ownerTarget));
    ownerPresence("owner");
    pane.rerender(mount());
    fireEvent.click(screen.getByRole("button", { name: "Hand back" }));
    await waitFor(() => expect(fixture.api.direct.request).toHaveBeenNthCalledWith(4, scopeId, "POST", `${scopeRoute}/terminal/actions`,
      expect.objectContaining({ type: "input_mode", mode: "shared", incarnation: ownerIncarnation }), undefined, undefined, ownerTarget));
  });

  it("does not control a replacement after an owner presence entry has gone stale", async () => {
    ownerPresence();
    fixture.api.post.mockResolvedValue({
      eligible: true, resourceRevision: "4", confirmationToken: "c".repeat(64),
      existingScopeId: "10000000-0000-4000-8000-000000000002", existingLifecycle: "shared",
    });
    render(<StudioWebTerminalSharing {...tab} runtimeId={fixture.runtimeId} />);
    fireEvent.click(screen.getByRole("button", { name: "Take control" }));
    expect((await screen.findByRole("status")).textContent).toBe("Couldn’t change control.");
    expect(fixture.api.direct.request).not.toHaveBeenCalled();
  });

  it.each([
    ["Web", () => <StudioWebTerminalSharing {...tab} runtimeId={fixture.runtimeId} />, "Not now", "dismiss", "owner"],
    ["Electron", () => <StudioDesktopTerminalSharing {...tab} />, "Hand back", "hand_back", "shared"],
  ] as const)("%s decides only the request displayed on the original pane", async (_host, mount, button, decision, inputMode) => {
    ownerPresence("owner");
    const id = "40000000-0000-4000-8000-000000000001";
    fixture.ownerEntries[tab.terminalId]!.controlRequest = { id, actorId: "user_riley", incarnation: ownerIncarnation };
    fixture.api.direct.request.mockImplementation(async (_scopeId, method) => method === "GET"
      ? { scopeId, incarnation: ownerIncarnation, terminalName: tab.name, owner: { actorId: ownerTarget.actorId, displayName: "Owner" },
        role: "owner", status: "active", inputMode: "owner" }
      : { scopeId, incarnation: ownerIncarnation, inputMode });
    render(mount());
    expect(screen.getByText("Riley Hart asks for control")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: button }));
    await waitFor(() => expect(fixture.api.direct.request).toHaveBeenNthCalledWith(2, scopeId, "POST", `${scopeRoute}/terminal/actions`,
      expect.objectContaining({ type: "decide_control_request", requestId: id, decision, incarnation: ownerIncarnation }),
      undefined, undefined, ownerTarget));
  });
});

async function openPicker() {
  fireEvent.click(screen.getByRole("button", { name: "Share…" }));
  return screen.findByRole("checkbox", { name: "Riley Hart" });
}

describe("Studio owner terminal Share on both hosts", () => {
  it.each([
    ["Web", (props: typeof tab) => <StudioWebTerminalSharing {...props} runtimeId={fixture.runtimeId} />],
    ["Electron", (props: typeof tab) => <StudioDesktopTerminalSharing {...props} />],
  ] as const)("%s sends only the selected Viewer and the clicked pane's exact incarnation", async (_host, mount) => {
    render(mount(tab));
    const recipient = await openPicker();
    expect((screen.getByRole("button", { name: "Share" }) as HTMLButtonElement).disabled).toBe(true);
    fireEvent.click(recipient);
    expect(screen.getByRole("radio", { name: "Viewer" }).getAttribute("aria-checked")).toBe("true");
    expect(fixture.api.post).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole("button", { name: "Share with 1 person" }));
    expect(await screen.findByRole("button", { name: "Shared" })).toBeTruthy();
    expect(fixture.api.post).toHaveBeenNthCalledWith(1, preflightRoute, {
      kind: "terminal", resourceId: tab.terminalId, expectedTerminalIncarnation: tab.version, organizationId: "org_acme",
    });
    expect(fixture.api.post).toHaveBeenNthCalledWith(2, `${scopeRoute}/grants`, expect.objectContaining({
      audience: { kind: "member", actorId: "user_riley" }, preset: "viewer", expectedRevision: "4",
    }));
    expect(fixture.api.post).toHaveBeenCalledTimes(2);
    expect(fixture.api.patch).not.toHaveBeenCalled();
  });

  it("says when only part of the organization directory is shown", async () => {
    const get = fixture.api.get.getMockImplementation()!;
    fixture.api.get.mockImplementation((path: string) => path.startsWith("/api/organizations/org_acme/members")
      ? Promise.resolve({ members: [], nextCursor: "fixture_cursor" }) : get(path));
    render(<StudioWebTerminalSharing {...tab} runtimeId={fixture.runtimeId} />);
    fireEvent.click(screen.getByRole("button", { name: "Share…" }));
    expect(await screen.findByText("Only part of this organization directory is shown.")).toBeTruthy();
    expect(fixture.api.get.mock.calls.filter(([path]) => path.includes("/members"))).toHaveLength(20);
  });

  it("reports partial sharing and retries only the recipient whose grant failed", async () => {
    const post = fixture.api.post.getMockImplementation()!;
    fixture.api.post.mockImplementationOnce(post).mockImplementationOnce(post)
      .mockRejectedValueOnce(new Error("second recipient failed"));
    render(<StudioWebTerminalSharing {...tab} runtimeId={fixture.runtimeId} />);
    fireEvent.click(await openPicker());
    fireEvent.click(screen.getByRole("checkbox", { name: "Morgan Bell" }));
    fireEvent.click(screen.getByRole("button", { name: "Share with 2 people" }));
    expect((await screen.findByRole("alert")).textContent).toContain("Some people may already have access.");
    expect(screen.queryByRole("button", { name: "Shared" })).toBeNull();

    fireEvent.click(screen.getByRole("button", { name: "Share with 2 people" }));
    expect(await screen.findByRole("button", { name: "Shared" })).toBeTruthy();
    expect(fixture.api.post).toHaveBeenCalledTimes(5);
    expect(fixture.api.post).toHaveBeenLastCalledWith(`${scopeRoute}/grants`, expect.objectContaining({
      audience: { kind: "member", actorId: "user_morgan" }, preset: "viewer",
    }));
  });

  it("reports incomplete sharing when the runtime leaves Editor typing disabled", async () => {
    fixture.api.patch.mockResolvedValue({ contributorControl: false });
    render(<StudioDesktopTerminalSharing {...tab} />);
    fireEvent.click(await openPicker());
    fireEvent.click(screen.getByRole("radio", { name: "Editor" }));
    fireEvent.click(screen.getByRole("button", { name: "Share with 1 person" }));
    expect((await screen.findByRole("alert")).textContent).toContain("Some people may already have access.");
    expect(screen.queryByRole("button", { name: "Shared" })).toBeNull();
  });

  it("discards the open picker after a replacement and requires confirmation for a team Editor", async () => {
    const mounted = render(<StudioDesktopTerminalSharing {...tab} />);
    await openPicker();
    fireEvent.click(screen.getByRole("radio", { name: "Everyone in Acme" }));
    fireEvent.click(screen.getByRole("radio", { name: "Editor" }));
    const acknowledgement = /allow everyone in Acme to run commands/i;
    expect((screen.getByRole("button", { name: "Share with everyone in Acme" }) as HTMLButtonElement).disabled).toBe(true);
    fireEvent.click(screen.getByRole("checkbox", { name: acknowledgement }));
    const replacement = { ...tab, version: `ti_${"e".repeat(32)}` };
    mounted.rerender(<StudioDesktopTerminalSharing {...replacement} />);
    expect(screen.queryByRole("dialog", { name: "Share terminal" })).toBeNull();
    expect(fixture.api.post).not.toHaveBeenCalled();
    await openPicker();
    fireEvent.click(screen.getByRole("radio", { name: "Everyone in Acme" }));
    fireEvent.click(screen.getByRole("radio", { name: "Editor" }));
    expect((screen.getByRole("button", { name: "Share with everyone in Acme" }) as HTMLButtonElement).disabled).toBe(true);
    fireEvent.click(screen.getByRole("checkbox", { name: acknowledgement }));
    fireEvent.click(screen.getByRole("button", { name: "Share with everyone in Acme" }));
    expect(await screen.findByRole("button", { name: "Shared" })).toBeTruthy();
    expect(fixture.api.post).toHaveBeenNthCalledWith(1, preflightRoute, expect.objectContaining({ expectedTerminalIncarnation: replacement.version }));
    expect(fixture.api.post).toHaveBeenNthCalledWith(2, `${scopeRoute}/grants`, expect.objectContaining({
      audience: { kind: "organization" }, preset: "contributor",
    }));
    expect(fixture.api.patch).toHaveBeenCalledExactlyOnceWith(`${scopeRoute}/terminal`, { contributorControl: true });
  });
});
