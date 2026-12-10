// @vitest-environment jsdom
import React from "react";
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { academyTabRef } from "@matrix-os/ui/academy";
import { resolveTabSurface } from "@matrix-os/ui/studio";

vi.mock("@desktop/renderer/src/features/studio/use-desktop-studio-flags", () => ({
  useDesktopFlagLookup: () => (flag: string) => flag === "studio_v2_academy_teams",
}));
const overview = vi.fn(async ({ orgId }: { orgId: string }) => ({
  status: "enabled", orgName: orgId === "org_a" ? "Acme" : "Beta", memberCount: 7, period: "month",
  tiles: { adoption: null, weeklyActive: null, tracksInProgress: null, certificates: null }, roles: [], rows: [],
}));
const client = {
  academy: {
    org: { overview, assignments: { list: vi.fn(async () => ({ assignments: [] })), create: vi.fn() }, plans: { get: vi.fn(async () => ({ plan: null })) } },
    home: vi.fn(async () => { throw new Error("offline"); }),
  },
};
vi.mock("@desktop/renderer/src/lib/matrix-client", () => ({ matrixClientFor: () => client }));

const { useConnection } = await import("@desktop/renderer/src/stores/connection");
const { registerAcademyDesktopStudio } = await import("@desktop/renderer/src/features/academy/academy-studio");

const signedIn = (organizationId: string | null, organizationStatus: "member" | "none" | "loading") =>
  useConnection.setState({ api: {} as never, userId: "user_1", organizationId, organizationStatus } as never);

beforeEach(() => useConnection.setState(useConnection.getInitialState(), true));
afterEach(cleanup);

// Fault detected: Electron Academy ignores the signed-in organization (fixture data, the wrong org after a
// switch, or Team still shown in personal context or while membership is pending).
describe("Electron Academy follows the active organization", () => {
  it("binds Team to the member organization, rebinds on a switch and hides it otherwise", async () => {
    signedIn("org_a", "member");
    const unregister = registerAcademyDesktopStudio({ openTab: vi.fn(), openSettings: vi.fn() });
    try {
      const tabRef = academyTabRef();
      const surface = resolveTabSurface(tabRef);
      if (!surface) throw new Error("Academy did not register its Studio surface");
      render(<surface.component tabId="academy" tabRef={tabRef} active />);
      fireEvent.click(await screen.findByRole("tab", { name: "Team" }));
      expect(await screen.findByText("Acme · 7 people")).toBeTruthy();
      act(() => signedIn("org_b", "member"));
      expect(await screen.findByText("Beta · 7 people")).toBeTruthy();
      act(() => signedIn("org_b", "loading"));
      expect(screen.queryByRole("tab", { name: "Team" })).toBeNull();
      act(() => signedIn(null, "none"));
      expect(screen.queryByRole("tab", { name: "Team" })).toBeNull();
    } finally {
      cleanup();
      unregister();
    }
  });
});
