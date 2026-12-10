// @vitest-environment jsdom
// Spec 2789 §19 (ENG-767): Web Studio's shared-item host. A `__shared__` tab re-authorizes through the shell's direct
// collaboration client with the exact scope-bound owner read, for the live verified organization.
// Faults detected: the adapter reading another route (a directory hit) or dropping the abort signal; the organization
// coming from anything but the verified membership state (a loading or non-member state must not authorize); the
// provider leaving the tab without a host.
import React from "react";
import "@testing-library/jest-dom/vitest";
import { act, cleanup, render, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { useContext } from "react";

const request = vi.fn();
const sharedTerminal = vi.fn((props: Record<string, unknown>) => <div data-testid="shared-terminal" data-scope={String(props.scopeId)} />);
vi.mock("../../shell/src/components/terminal/ShellSharedTerminal", () => ({ ShellSharedTerminal: (props: Record<string, unknown>) => sharedTerminal(props) }));
vi.mock("../../shell/src/lib/collaboration-organization", () => ({
  useShellCollaborationApi: () => ({ direct: { request, requestScope: async (...args: unknown[]) => ({ body: await request(...args), runtimeId: "vps:0f9e8d7c-6b5a-4c3d-8e2f-1a0b9c8d7e6f" }) } }),
}));

import { createStudioSharedReauthorize, parseStudioSharedPath, StudioSharedContext, studioSharedPath, studioSharedRef, StudioSharedSurface, type StudioSharedHost } from "@matrix-os/ui/studio";
import { OrganizationStateProvider } from "../../shell/src/lib/collaboration-organization-state";
import { useWindowManager } from "../../shell/src/hooks/useWindowManager";
import { readShellSharedScope, WebStudioSharedProvider } from "../../shell/src/lib/studio-shared-host";

afterEach(() => { cleanup(); request.mockReset(); });

const SCOPE_ID = "6f1c2a4e-0b7d-4c1e-9a52-3e8f7d6c5b4a";
const LOCATOR = { scopeId: SCOPE_ID, runtimeId: "vps:0f9e8d7c-6b5a-4c3d-8e2f-1a0b9c8d7e6f", ownerId: "user_owner", kind: "chat" as const, authorityGeneration: 2 };
const SCOPE = {
  id: SCOPE_ID, ownerId: "user_owner", organizationId: "org_alpha", kind: "chat", resourceId: "chat_1", membershipMode: "direct",
  lifecycle: "shared", revision: "1", authEpoch: "1", authorityGeneration: "2", role: "viewer",
  capabilities: { read: true, discuss: false, manageMembers: false, requestAi: false },
};

describe("Web Studio shared-item host", () => {
  it("reads the exact scope route on the owner runtime, with the caller's signal", async () => {
    request.mockResolvedValue(SCOPE);
    const signal = new AbortController().signal;
    // ui-review: the runtime is the one of the session that answered THIS request (requestScope), not a later describe().
    const requestScope = vi.fn(async () => ({ body: SCOPE, runtimeId: LOCATOR.runtimeId }));
    const describe = vi.fn(() => ({ state: "connected", origin: "https://owner", expiresAt: null, runtimeId: "owned-reconnected" }));
    const read = await readShellSharedScope({ direct: { requestScope, describe } } as never)(SCOPE_ID, signal);
    expect(requestScope).toHaveBeenCalledWith(SCOPE_ID, "GET", `/api/collaboration/scopes/${SCOPE_ID}`, undefined, undefined, signal);
    expect(read).toEqual({ scope: SCOPE, runtimeId: LOCATOR.runtimeId });
    expect(describe).not.toHaveBeenCalled();
  });

  // WS-11 (ENG-767): the runtime comes from the signed direct session (validated against the platform ticket), so a tab
  // persisted for one runtime can't restore against another. Fault: the gate trusting routing alone.
  it("a persisted runtime that differs from the signed session's runtime is unavailable", async () => {
    request.mockResolvedValue(SCOPE);
    const api = { direct: { request, requestScope: async (...args: unknown[]) => ({ body: await request(...args), runtimeId: "owned-elsewhere" }) } };
    const reauthorize = createStudioSharedReauthorize(readShellSharedScope(api as never));
    await expect(reauthorize(LOCATOR, { organizationId: "org_alpha", signal: new AbortController().signal })).resolves.toEqual({ status: "unavailable", reason: "not_found" });
    const same = { direct: { request, requestScope: async (...args: unknown[]) => ({ body: await request(...args), runtimeId: LOCATOR.runtimeId }) } };
    await expect(createStudioSharedReauthorize(readShellSharedScope(same as never))(LOCATOR, { organizationId: "org_alpha", signal: new AbortController().signal })).resolves.toMatchObject({ status: "ok" });
  });

  it("a tab under the provider re-authorizes for the verified organization and opens the kind's placeholder", async () => {
    // A project has no Studio view yet; shared Chats mount WS-5's view (studio-shared-chat-view.test.tsx).
    request.mockResolvedValue({ ...SCOPE, kind: "project", resourceId: "proj_1" });
    render(
      <OrganizationStateProvider value={{ status: "member", organizationId: "org_alpha" }}>
        <WebStudioSharedProvider close={vi.fn()}><StudioSharedSurface tabId="w1" tabRef={studioSharedRef({ ...LOCATOR, kind: "project" })!} active /></WebStudioSharedProvider>
      </OrganizationStateProvider>,
    );
    expect(await screen.findByRole("region", { name: "Opening shared projects in Studio is coming" })).toBeInTheDocument();
    expect(request).toHaveBeenCalledWith(SCOPE_ID, "GET", `/api/collaboration/scopes/${SCOPE_ID}`, undefined, undefined, expect.any(AbortSignal));
  });

  it("waits, without a request, while the membership is still loading", async () => {
    render(
      <OrganizationStateProvider value={{ status: "loading", organizationId: null }}>
        <WebStudioSharedProvider close={vi.fn()}><StudioSharedSurface tabId="w1" tabRef={studioSharedRef(LOCATOR)!} active /></WebStudioSharedProvider>
      </OrganizationStateProvider>,
    );
    expect(screen.getByRole("status", { name: "Opening shared chat" })).toBeInTheDocument();
    expect(request).not.toHaveBeenCalled();
  });

  it.each(["unavailable", "none"] as const)("a %s membership authorizes nothing", async (status) => {
    request.mockResolvedValue(SCOPE);
    render(
      <OrganizationStateProvider value={{ status, organizationId: "org_alpha" }}>
        <WebStudioSharedProvider close={vi.fn()}><StudioSharedSurface tabId="w1" tabRef={studioSharedRef(LOCATOR)!} active /></WebStudioSharedProvider>
      </OrganizationStateProvider>,
    );
    await waitFor(() => expect(screen.getByRole("region", { name: "This shared item isn't available" })).toBeInTheDocument());
    expect(request).not.toHaveBeenCalled();
  });

  // ENG-570. Fault: a terminal view's bound incarnation never reaching the window's saved path (a reload would
  // re-attach blind).
  it("a bound terminal incarnation is written into that window's saved path", () => {
    const ref = studioSharedRef({ ...LOCATOR, kind: "terminal" })!;
    useWindowManager.setState({ windows: [{ id: "w1", title: "Shared item", path: studioSharedPath(ref)!, x: 0, y: 0, width: 1, height: 1, minimized: false, zIndex: 1 }] });
    let host: StudioSharedHost | null = null;
    function Probe() { host = useContext(StudioSharedContext); return null; }
    render(
      <OrganizationStateProvider value={{ status: "member", organizationId: "org_alpha" }}>
        <WebStudioSharedProvider close={vi.fn()}><Probe /></WebStudioSharedProvider>
      </OrganizationStateProvider>,
    );
    act(() => { host!.bindTerminalIncarnation!("w1", "inc_9b2c"); });
    expect(parseStudioSharedPath(useWindowManager.getState().windows[0]!.path)).toEqual({ ...ref, terminalIncarnation: "inc_9b2c" });
  });

  // ENG-767 + ENG-570: a terminal-kind shared tab mounts WS-1's viewer with the exact team target (scope, owner, runtime,
  // the verified scope's organization, and the bound incarnation on restore) and reports the incarnation it attaches to.
  // Fault: a terminal share opening the placeholder, or the viewer built from anything but the locator + verified scope.
  it("a shared terminal mounts the Team terminal viewer with the exact target and its bound incarnation", async () => {
    request.mockResolvedValue({ ...SCOPE, kind: "terminal", resourceId: "tt_1" });
    sharedTerminal.mockClear();
    const terminal = { ...LOCATOR, kind: "terminal" as const, terminalIncarnation: "terminal-abc" };
    render(
      <OrganizationStateProvider value={{ status: "member", organizationId: "org_alpha" }}>
        <WebStudioSharedProvider close={vi.fn()}><StudioSharedSurface tabId="w9" tabRef={studioSharedRef(terminal)!} active /></WebStudioSharedProvider>
      </OrganizationStateProvider>,
    );
    expect(await screen.findByTestId("shared-terminal")).toHaveAttribute("data-scope", SCOPE_ID);
    expect(sharedTerminal).toHaveBeenLastCalledWith(expect.objectContaining({
      scopeId: SCOPE_ID,
      team: { scopeId: SCOPE_ID, ownerId: "user_owner", runtimeId: LOCATOR.runtimeId, organizationId: "org_alpha", incarnation: "terminal-abc" },
      onIncarnation: expect.any(Function),
    }));
  });
});
