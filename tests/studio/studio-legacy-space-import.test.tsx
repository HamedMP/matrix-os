// @vitest-environment jsdom
import React from "react";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import type { StudioSpaceImportLegacyInput } from "@matrix-os/contracts/studio";
import * as studio from "@matrix-os/ui/studio";
import { sidebarStudioSpaceFacts } from "../../packages/ui/src/studio/model/sidebar-owner-spaces";

afterEach(() => {
  cleanup();
  localStorage.clear();
});

it("imports only confirmed previous Spaces for the bound owner and keeps unresolved data", async () => {
  const project = "us_42";
  const deviceId = "4844a161-accc-4fb9-86fd-cc1029af3d9d";
  const workspaceId = `tws_${"1".repeat(32)}`;
  const tabId = `tt_${"2".repeat(32)}`;
  const incarnation = `ti_${"3".repeat(32)}`;
  const computerId = "computer:main";
  const computer = { kind: "runtime", runtimeSlot: "primary" } as const;
  const raw = JSON.stringify({
    version: 1, spaces: [{ id: project, computer: "primary", name: "Release queue", color: "blue" }],
    members: { [`primary|${workspaceId}:${tabId}`]: project, "primary|no-longer-listed": project },
  });
  localStorage.setItem(studio.LEGACY_STUDIO_SPACES_STORAGE_KEY, raw);
  localStorage.setItem("studio-next:workspace.v1", JSON.stringify({
    tabs: [{ kind: "studio-scope", params: { scope: "space", scopeId: project, pinned: true } }],
  }));
  const spacesImport = vi.fn(async (_input: StudioSpaceImportLegacyInput) => ({
    id: "600fd4bc-cf19-4e27-a0af-1b01a5fed89d", revision: 1, name: "Release queue", pinned: true,
  }));
  const controller = studio.createStudioSpacesController();
  controller.bind("owner", { list: async () => ({ spaces: [] }), importLegacy: spacesImport } as unknown as studio.StudioSpacesSdk);
  await controller.refresh();
  const sources: studio.SidebarSources = {
    now: 0,
    ownerSpaces: { spaces: [], computers: { [computerId]: computer } },
    computers: [{
      id: computerId, label: "Main", kind: "matrix", connection: "connected", projects: [],
      terminals: [{ id: `${workspaceId}:${tabId}`, incarnation, title: "Test shell", status: "idle" }],
    }],
  };
  const items = sidebarStudioSpaceFacts(sources, sources.ownerSpaces!.computers);
  render(<studio.StudioLegacySpacesImport controller={controller} authorityKey="owner" deviceId={deviceId} sources={sources} items={items} />);
  fireEvent.click(screen.getByRole("button", { name: "Import previous Spaces" }));
  expect(spacesImport).not.toHaveBeenCalled();
  fireEvent.click(screen.getByRole("button", { name: "Import to this account" }));
  await waitFor(() => expect(spacesImport).toHaveBeenCalledExactlyOnceWith({
    source: { kind: "legacy", deviceId, legacyId: project }, name: "Release queue", color: "blue",
    placement: { kind: "computer", computer }, pinned: true,
    items: [{ kind: "terminal", computer, workspaceId, tabId, incarnation }],
  }, expect.anything()));
  await screen.findByText("1 saved item could not be matched. You can retry.");
  expect(localStorage.getItem(studio.LEGACY_STUDIO_SPACES_STORAGE_KEY)).toBe(raw);
});
