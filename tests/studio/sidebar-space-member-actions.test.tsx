// @vitest-environment jsdom
import React, { useSyncExternalStore } from "react";
import "@testing-library/jest-dom/vitest";
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import type { StudioSpace, StudioSpaceSetMembershipInput } from "@matrix-os/contracts/studio";
import * as studio from "@matrix-os/ui/studio";
import { sidebarStudioSpaceFacts, withSidebarOwnerSpaces } from "../../packages/ui/src/studio/model/sidebar-owner-spaces";

afterEach(cleanup);

it.each(["menu", "drag", "pending-read", "pinned-parent"])("keeps an exact terminal membership through %s", async (interaction) => {
  const computerId = "computer:main";
  const computer = { kind: "runtime", runtimeSlot: "primary" } as const;
  const id = "4844a161-accc-4fb9-86fd-cc1029af3d9d";
  const workspaceId = `tws_${"1".repeat(32)}`;
  const tabId = `tt_${"2".repeat(32)}`;
  const incarnation = `ti_${"3".repeat(32)}`;
  const pinnedParent = interaction === "pinned-parent";
  const item = pinnedParent ? { kind: "agent", computer, nodeId: "worker" } : { kind: "terminal", computer, workspaceId, tabId, incarnation };
  const parentRef = `${workspaceId}:tt_${"5".repeat(32)}`;
  let space: StudioSpace = {
    id, revision: 1, name: "Release queue", color: null, placement: { kind: "all" }, pinned: false, linkedProject: null,
    source: { kind: "created" }, updatedAt: new Date().toISOString(),
  };
  let second = interaction === "pending-read" ? { ...space, id: "600fd4bc-cf19-4e27-a0af-1b01a5fed89d", name: "Review queue" } : null;
  const sources: studio.SidebarSources = {
    computers: [{
      id: computerId, label: "Main", kind: "matrix", connection: "connected", projects: [],
      terminals: [
        { id: `${workspaceId}:${tabId}`, incarnation, title: "Test shell", workspaceTab: { tabName: "Test shell" }, status: "idle" },
        ...(second ? [{ id: `${workspaceId}:tt_${"4".repeat(32)}`, incarnation, title: "Other shell", status: "idle" as const }] : []),
        ...(pinnedParent ? [{ id: parentRef, incarnation, title: "Coordinator", workspaceTab: { tabName: "Coordinator" }, status: "working" as const }] : []),
      ],
    }], now: Date.now(),
    ...(pinnedParent ? { agents: [
      { nodeId: "coordinator", computerId, runtimeSlot: "primary", terminalId: parentRef, incarnation, title: "Coordinator", status: "working" as const, live: true },
      { nodeId: "worker", computerId, runtimeSlot: "primary", terminalId: `${workspaceId}:${tabId}`, incarnation,
        parentNodeId: "coordinator", title: "Test shell", status: "idle" as const, live: true },
    ] } : {}),
  };
  let membership: StudioSpaceSetMembershipInput | undefined;
  const setMembership = vi.fn(async (input: StudioSpaceSetMembershipInput) => {
    membership = input;
    space = { ...space, revision: space.revision + 1 };
    return space;
  });
  const members = vi.fn(async () => ({ memberships: membership ? [{ spaceId: id, item: membership.item, present: membership.present }] : [] }));
  const client = {
    list: async () => ({ spaces: second ? [space, second] : [space] }),
    members,
    setMembership,
  } as unknown as studio.StudioSpacesSdk;
  const controller = studio.createStudioSpacesController();
  const computers = { [computerId]: computer };
  const facts = sidebarStudioSpaceFacts(sources, computers);
  const reportFailure = vi.fn();
  function Sidebar() {
    const snapshot = useSyncExternalStore(controller.subscribe, controller.getSnapshot);
    const membershipRead = studio.useStudioSpaceMembershipRead(controller, snapshot, facts);
    const spaces = { spaces: snapshot.spaces, computers };
    const current = withSidebarOwnerSpaces(sources, spaces, facts, membershipRead.memberships);
    const { rows } = studio.buildSidebarModel({
      ...studio.DEFAULT_SIDEBAR_CONFIG, groupBy: second ? "space" : "workspace", thenBy: "none",
      ...(pinnedParent ? { pins: [{ kind: "terminal", id: `a:${computerId}:coordinator` }] } : {}),
    }, current, { collapsed: { "z:pinned": false } });
    const spaceActions = studio.useSidebarSpaceActions(controller, snapshot, facts, membershipRead, reportFailure);
    return <studio.SidebarTree rows={rows} onOpen={vi.fn()} onToggle={vi.fn()} initialHeight={300}
      spaceActions={spaceActions}
      wrapRow={(row, element) => <studio.RegistryRowMenu row={row} spaceActions={spaceActions} isFlagOn={() => true}>{element}</studio.RegistryRowMenu>} />;
  }
  render(<Sidebar />);
  await act(async () => {
    controller.bind("owner", client);
    await controller.refresh();
  });
  const terminal = () => screen.getByRole("treeitem", { name: /^Test shell/ });
  const transfer = {
    types: [] as string[],
    setData(type: string) { this.types.push(type); },
    effectAllowed: "none", dropEffect: "none",
  };
  await waitFor(() => expect(terminal().closest("[draggable=true]")).not.toBeNull());
  if (interaction === "menu" || pinnedParent) {
    fireEvent.contextMenu(terminal());
    const add = await screen.findByRole("menuitem", { name: "Add to space" });
    fireEvent.keyDown(add, { key: "ArrowRight" });
    fireEvent.click(await screen.findByRole("menuitem", { name: "Release queue" }));
  } else {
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

  if (pinnedParent) {
    const release = screen.getByRole("treeitem", { name: "Release queue" });
    await waitFor(() => expect(release.parentElement?.nextElementSibling).toContainElement(terminal()));
    const pinnedHeader = screen.getByRole("treeitem", { name: "Pinned, 1" });
    expect(pinnedHeader.parentElement?.nextElementSibling).toContainElement(screen.getByRole("treeitem", { name: /^Coordinator/ }));
    return;
  }
  await waitFor(() => expect(terminal().closest("[draggable=true]")).not.toBeNull());
  if (interaction === "menu") {
    await act(async () => fireEvent.contextMenu(terminal()));
    const remove = await screen.findByRole("menuitem", { name: "Remove from space" });
    fireEvent.keyDown(remove, { key: "ArrowRight" });
    fireEvent.click(await screen.findByRole("menuitem", { name: "Release queue" }));
  } else {
    fireEvent.dragStart(terminal(), { dataTransfer: transfer });
    const unsorted = () => screen.getByRole("treeitem", { name: "Unsorted" });
    if (second) {
      const currentItem = membership!.item;
      const delayed = Promise.withResolvers<Awaited<ReturnType<typeof members>>>();
      members.mockReturnValueOnce(delayed.promise);
      second = { ...second, revision: 2 };
      await act(() => controller.refresh());
      await act(async () => fireEvent.drop(unsorted(), { dataTransfer: transfer }));
      await act(async () => delayed.resolve({ memberships: [
        { spaceId: id, item: currentItem, present: true }, { spaceId: second!.id, item: currentItem, present: true },
      ] }));
      expect(setMembership).toHaveBeenCalledTimes(1);
      return;
    }
    fireEvent.drop(unsorted(), { dataTransfer: transfer });
  }
  await waitFor(() => expect(setMembership).toHaveBeenLastCalledWith({ id, baseRevision: 2, item, present: false }, expect.anything()));
  expect(setMembership).toHaveBeenCalledTimes(2);
  expect(reportFailure).not.toHaveBeenCalled();
});
