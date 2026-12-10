// @vitest-environment jsdom
// Spec 2789 §19 (ENG-767): Electron Studio's shared-item host. A `__shared__` tab re-authorizes through the renderer's
// direct collaboration client with the exact scope-bound owner read, for the trusted core's verified organization.
// Faults detected: the adapter reading another route or dropping the abort signal; the organization coming from
// anything but a verified "member" connection state; a loading state firing a request.
import React from "react";
import "@testing-library/jest-dom/vitest";
import { act, cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

const request = vi.fn();
const sharedTerminal = vi.fn((props: Record<string, unknown>) => <div data-testid="shared-terminal" data-scope={String(props.scopeId)} />);
vi.mock("@desktop/renderer/src/features/terminal/DesktopSharedTerminal", () => ({ DesktopSharedTerminal: (props: Record<string, unknown>) => sharedTerminal(props) }));
vi.mock("@desktop/renderer/src/features/collaboration/DesktopCollaborationOrganization", () => ({
  useDesktopCollaborationApi: () => ({ direct: { request, requestScope: async (...args: unknown[]) => ({ body: await request(...args), runtimeId: "vps:0f9e8d7c-6b5a-4c3d-8e2f-1a0b9c8d7e6f" }) } }),
}));

import { useContext } from "react";
import { createStudioSharedReauthorize, StudioSharedContext, studioSharedRef, StudioSharedSurface, type StudioSharedHost } from "@matrix-os/ui/studio";
import { useConnection } from "@desktop/renderer/src/stores/connection";
import { useTabs } from "@desktop/renderer/src/stores/tabs";
import { DesktopStudioSharedProvider, readDesktopSharedScope } from "@desktop/renderer/src/lib/studio-shared-host";

const initial = useConnection.getState();
afterEach(() => { cleanup(); request.mockReset(); useConnection.setState(initial, true); useTabs.setState({ tabs: [], activeTabId: null }); });

const SCOPE_ID = "6f1c2a4e-0b7d-4c1e-9a52-3e8f7d6c5b4a";
const LOCATOR = { scopeId: SCOPE_ID, runtimeId: "vps:0f9e8d7c-6b5a-4c3d-8e2f-1a0b9c8d7e6f", ownerId: "user_owner", kind: "project" as const, authorityGeneration: 1 };
const SCOPE = {
  id: SCOPE_ID, ownerId: "user_owner", organizationId: "org_alpha", kind: "project", resourceId: "proj_1", membershipMode: "direct",
  lifecycle: "shared", revision: "1", authEpoch: "1", authorityGeneration: "1", role: "editor",
  capabilities: { read: true, discuss: true, manageMembers: false, requestAi: false },
};

const surface = () => (
  <DesktopStudioSharedProvider close={vi.fn()}><StudioSharedSurface tabId="t1" tabRef={studioSharedRef(LOCATOR)!} active /></DesktopStudioSharedProvider>
);

describe("Electron Studio shared-item host", () => {
  it("reads the exact scope route on the owner runtime, with the caller's signal", async () => {
    request.mockResolvedValue(SCOPE);
    const signal = new AbortController().signal;
    const read = await readDesktopSharedScope({ direct: { request, requestScope: async (...args: unknown[]) => ({ body: await request(...args), runtimeId: LOCATOR.runtimeId }) } } as never)(SCOPE_ID, signal);
    expect(request).toHaveBeenCalledWith(SCOPE_ID, "GET", `/api/collaboration/scopes/${SCOPE_ID}`, undefined, undefined, signal);
    expect(read).toEqual({ scope: SCOPE, runtimeId: LOCATOR.runtimeId });
  });

  // WS-11 (ENG-767): the runtime comes from the signed direct session (validated against the platform ticket), so a tab
  // persisted for one runtime can't restore against another. Fault: the gate trusting routing alone.
  it("a persisted runtime that differs from the signed session's runtime is unavailable", async () => {
    request.mockResolvedValue(SCOPE);
    const api = { direct: { request, requestScope: async (...args: unknown[]) => ({ body: await request(...args), runtimeId: "owned-elsewhere" }) } };
    const reauthorize = createStudioSharedReauthorize(readDesktopSharedScope(api as never));
    await expect(reauthorize(LOCATOR, { organizationId: "org_alpha", signal: new AbortController().signal })).resolves.toEqual({ status: "unavailable", reason: "not_found" });
    const same = { direct: { request, requestScope: async (...args: unknown[]) => ({ body: await request(...args), runtimeId: LOCATOR.runtimeId }) } };
    await expect(createStudioSharedReauthorize(readDesktopSharedScope(same as never))(LOCATOR, { organizationId: "org_alpha", signal: new AbortController().signal })).resolves.toMatchObject({ status: "ok" });
  });

  it("re-authorizes for the verified member organization, and again when it changes", async () => {
    request.mockResolvedValue(SCOPE);
    useConnection.setState({ platformHost: "https://app.matrix-os.com", organizationStatus: "member", organizationId: "org_alpha" });
    render(surface());
    expect(await screen.findByRole("region", { name: "Opening shared projects in Studio is coming" })).toBeInTheDocument();
    expect(request).toHaveBeenCalledWith(SCOPE_ID, "GET", `/api/collaboration/scopes/${SCOPE_ID}`, undefined, undefined, expect.any(AbortSignal));
    act(() => { useConnection.setState({ organizationId: "org_beta" }); });
    expect(await screen.findByRole("region", { name: "This shared item isn't available" })).toBeInTheDocument();
    expect(request).toHaveBeenCalledTimes(2);
  });

  it("waits without a request while the organization is loading; a non-member authorizes nothing", () => {
    useConnection.setState({ organizationStatus: "loading", organizationId: "org_alpha" });
    render(surface());
    expect(screen.getByRole("status", { name: "Opening shared project" })).toBeInTheDocument();
    act(() => { useConnection.setState({ organizationStatus: "none", organizationId: null }); });
    expect(screen.getByRole("region", { name: "This shared item isn't available" })).toBeInTheDocument();
    expect(request).not.toHaveBeenCalled();
  });

  // ENG-570. Fault: a terminal view's bound incarnation never reaching the tab's ref (a restore would re-attach blind),
  // or the binding touching another tab or a non-shared tab.
  it("a bound terminal incarnation is written into that shared tab's ref, and only there", () => {
    const terminal = studioSharedRef({ ...LOCATOR, kind: "terminal" })!;
    const id = useTabs.getState().openTab({ kind: "studio", title: "Shared item", studioRef: terminal });
    const other = useTabs.getState().openTab({ kind: "studio", title: "Brain", studioRef: { kind: "builtin", computerId: "local", path: "__brain__" } });
    let host: StudioSharedHost | null = null;
    function Probe() { host = useContext(StudioSharedContext); return null; }
    render(<DesktopStudioSharedProvider close={vi.fn()}><Probe /></DesktopStudioSharedProvider>);
    act(() => { host!.bindTerminalIncarnation!(id, "inc_9b2c"); host!.bindTerminalIncarnation!(other, "inc_9b2c"); });
    const tabs = useTabs.getState().tabs;
    expect(tabs.find((tab) => tab.id === id)?.studioRef).toEqual({ ...terminal, terminalIncarnation: "inc_9b2c" });
    expect(tabs.find((tab) => tab.id === other)?.studioRef).toEqual({ kind: "builtin", computerId: "local", path: "__brain__" });
  });

  // ENG-767 + ENG-570: same as Web, with DesktopSharedTerminal.
  it("a shared terminal mounts the Team terminal viewer with the exact target and its bound incarnation", async () => {
    request.mockResolvedValue({ ...SCOPE, kind: "terminal", resourceId: "tt_1" });
    sharedTerminal.mockClear();
    useConnection.setState({ platformHost: "https://app.matrix-os.com", organizationStatus: "member", organizationId: "org_alpha" });
    const terminal = { ...LOCATOR, kind: "terminal" as const, terminalIncarnation: "terminal-abc" };
    render(<DesktopStudioSharedProvider close={vi.fn()}><StudioSharedSurface tabId="t9" tabRef={studioSharedRef(terminal)!} active /></DesktopStudioSharedProvider>);
    expect(await screen.findByTestId("shared-terminal")).toHaveAttribute("data-scope", SCOPE_ID);
    expect(sharedTerminal).toHaveBeenLastCalledWith(expect.objectContaining({
      scopeId: SCOPE_ID,
      team: { scopeId: SCOPE_ID, ownerId: "user_owner", runtimeId: LOCATOR.runtimeId, organizationId: "org_alpha", incarnation: "terminal-abc" },
      onIncarnation: expect.any(Function),
    }));
  });
});
