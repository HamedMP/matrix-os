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
vi.mock("@desktop/renderer/src/features/collaboration/DesktopCollaborationOrganization", () => ({
  useDesktopCollaborationApi: () => ({ direct: { request } }),
}));

import { studioSharedRef, StudioSharedSurface } from "@matrix-os/ui/studio";
import { useConnection } from "@desktop/renderer/src/stores/connection";
import { DesktopStudioSharedProvider, readDesktopSharedScope } from "@desktop/renderer/src/lib/studio-shared-host";

const initial = useConnection.getState();
afterEach(() => { cleanup(); request.mockReset(); useConnection.setState(initial, true); });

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
    await readDesktopSharedScope({ direct: { request } } as never)(SCOPE_ID, signal);
    expect(request).toHaveBeenCalledWith(SCOPE_ID, "GET", `/api/collaboration/scopes/${SCOPE_ID}`, undefined, undefined, signal);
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
});
