// @vitest-environment jsdom
import React, { useSyncExternalStore } from "react";
import "@testing-library/jest-dom/vitest";
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import type { StudioSpace, StudioSpaceSetMembershipInput } from "@matrix-os/contracts/studio";
import * as studio from "@matrix-os/ui/studio";
import { sidebarStudioSpaceFacts, withSidebarOwnerSpaces } from "../../packages/ui/src/studio/model/sidebar-owner-spaces";

afterEach(cleanup);

it.each(["menu", "drag"])("adds a terminal with %s and removes it through the sidebar menu", async (interaction) => {
  const computerId = "computer:main";
  const computer = { kind: "runtime", runtimeSlot: "primary" } as const;
  const id = "4844a161-accc-4fb9-86fd-cc1029af3d9d";
  const workspaceId = `tws_${"1".repeat(32)}`;
  const tabId = `tt_${"2".repeat(32)}`;
  const incarnation = `ti_${"3".repeat(32)}`;
  const item = { kind: "terminal", computer, workspaceId, tabId, incarnation };
  let space: StudioSpace = {
    id, revision: 1, name: "Release queue", color: null, placement: { kind: "all" }, pinned: false, linkedProject: null,
    source: { kind: "created" }, updatedAt: new Date().toISOString(),
  };
  const sources: studio.SidebarSources = {
    computers: [{
      id: computerId, label: "Main", kind: "matrix", connection: "connected", projects: [],
      terminals: [{ id: `${workspaceId}:${tabId}`, incarnation, title: "Test shell", workspaceTab: { tabName: "Test shell" }, status: "idle" }],
    }], now: Date.now(),
  };
  let membership: StudioSpaceSetMembershipInput | undefined;
  const setMembership = vi.fn(async (input: StudioSpaceSetMembershipInput) => {
    membership = input;
    space = { ...space, revision: space.revision + 1 };
    return space;
  });
  const client = {
    list: async () => ({ spaces: [space] }),
    members: async () => ({ memberships: membership ? [{ spaceId: id, item: membership.item, present: membership.present }] : [] }),
    setMembership,
  } as unknown as studio.StudioSpacesSdk;
  const controller = studio.createStudioSpacesController();
  controller.bind("owner", client);
  await controller.refresh();
  const computers = { [computerId]: computer };
  const facts = sidebarStudioSpaceFacts(sources, computers);
  const reportFailure = vi.fn();
  function Sidebar() {
    const snapshot = useSyncExternalStore(controller.subscribe, controller.getSnapshot);
    const memberships = studio.useStudioSpaceMemberships(controller, snapshot, facts);
    const spaces = { spaces: snapshot.spaces, computers };
    const current = withSidebarOwnerSpaces(sources, spaces, facts, memberships);
    const { rows } = studio.buildSidebarModel({ ...studio.DEFAULT_SIDEBAR_CONFIG, groupBy: "workspace", thenBy: "none" }, current);
    const spaceActions = studio.useSidebarSpaceActions(controller, snapshot, facts, memberships, reportFailure);
    return <studio.SidebarTree rows={rows} onOpen={vi.fn()} onToggle={vi.fn()} initialHeight={300}
      spaceActions={spaceActions}
      wrapRow={(row, element) => <studio.RegistryRowMenu row={row} spaceActions={spaceActions} isFlagOn={() => true}>{element}</studio.RegistryRowMenu>} />;
  }
  render(<Sidebar />);
  const terminal = () => screen.getByRole("treeitem", { name: /^Test shell/ });
  if (interaction === "menu") {
    fireEvent.contextMenu(terminal());
    const add = await screen.findByRole("menuitem", { name: "Add to space" });
    fireEvent.keyDown(add, { key: "ArrowRight" });
    fireEvent.click(await screen.findByRole("menuitem", { name: "Release queue" }));
  } else {
    const transfer = {
      types: [] as string[],
      setData(type: string) { this.types.push(type); },
      effectAllowed: "none", dropEffect: "none",
    };
    const spaceHeader = screen.getByRole("treeitem", { name: "Release queue" });
    expect(terminal().closest("[draggable=true]")).not.toBeNull();
    fireEvent.drop(spaceHeader, { dataTransfer: transfer });
    expect(setMembership).not.toHaveBeenCalled();
    fireEvent.dragStart(terminal(), { dataTransfer: transfer });
    fireEvent.dragOver(spaceHeader, { dataTransfer: transfer });
    expect(transfer.dropEffect).toBe("move");
    fireEvent.drop(spaceHeader, { dataTransfer: transfer });
  }
  await waitFor(() => expect(setMembership).toHaveBeenLastCalledWith({ id, baseRevision: 1, item, present: true }, expect.anything()));

  await act(async () => fireEvent.contextMenu(terminal()));
  const remove = await screen.findByRole("menuitem", { name: "Remove from space" });
  fireEvent.keyDown(remove, { key: "ArrowRight" });
  fireEvent.click(await screen.findByRole("menuitem", { name: "Release queue" }));
  await waitFor(() => expect(setMembership).toHaveBeenLastCalledWith({ id, baseRevision: 2, item, present: false }, expect.anything()));
  expect(setMembership).toHaveBeenCalledTimes(2);
  expect(reportFailure).not.toHaveBeenCalled();
});
