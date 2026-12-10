// @vitest-environment jsdom
import React from "react";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { StudioWebTerminalSharing } from "../../shell/src/components/terminal/TerminalSharing";
import { StudioDesktopTerminalSharing } from "../../desktop/src/renderer/src/features/terminal/DesktopTerminalSharing";

const fixture = vi.hoisted(() => ({
  api: { get: vi.fn(), post: vi.fn(), put: vi.fn(), patch: vi.fn() },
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
    if (path === preflightRoute) return { eligible: true, resourceRevision: "4", confirmationToken: "c".repeat(64), existingScopeId: scopeId };
    if (path === `${scopeRoute}/grants`) {
      const row = { ...grant, audience: body.audience, preset: body.preset };
      grants = [row];
      return row;
    }
    throw new Error(`Unexpected POST ${path}`);
  });
});
afterEach(cleanup);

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
