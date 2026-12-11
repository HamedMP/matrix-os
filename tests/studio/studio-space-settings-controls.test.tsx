// @vitest-environment jsdom
import React, { useSyncExternalStore } from "react";
import "@testing-library/jest-dom/vitest";
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { MatrixClientError } from "@matrix-os/client";
import type { StudioSpace, StudioSpaceUpdateInput } from "@matrix-os/contracts/studio";
import {
  createStudioSpacePageInlineActions, createStudioSpacesController, studioScopeToken, StudioScopePageContext,
  StudioSpacePageSurface, type StudioSpacesSdk,
} from "@matrix-os/ui/studio";
import { StudioSpaceSettingsControls } from "../../packages/ui/src/studio/shell/StudioSpaceSettingsControls";

afterEach(cleanup);

it("commits revision-scoped rename and pin and keeps Delete behind confirmation", async () => {
  const id = "4844a161-accc-4fb9-86fd-cc1029af3d9d";
  let space: StudioSpace = {
    id, revision: 1, name: "Release queue", color: null, placement: { kind: "all" }, pinned: false, linkedProject: null,
    source: { kind: "created" }, updatedAt: new Date().toISOString(),
  };
  const update = vi.fn(async ({ baseRevision, ...patch }: StudioSpaceUpdateInput) => {
    space = { ...space, ...patch, revision: baseRevision + 1 };
    return space;
  });
  const remove = vi.fn(async () => ({ id }));
  const client = { list: async () => ({ spaces: [space] }), update, delete: remove } as unknown as StudioSpacesSdk;
  const controller = createStudioSpacesController();
  controller.bind("owner", client);
  await controller.refresh();
  function Page() {
    const { spaces } = useSyncExternalStore(controller.subscribe, controller.getSnapshot);
    return spaces[0] ? <ul><StudioSpaceSettingsControls space={spaces[0]} controller={controller} sources={{ computers: [], now: 0 }} /></ul> : <p>Removed</p>;
  }
  render(<Page />);
  fireEvent.click(screen.getByRole("button", { name: "Rename space" }));
  const name = screen.getByRole("textbox", { name: "Space name" });
  fireEvent.change(name, { target: { value: "Release review" } });
  fireEvent.submit(name.closest("form")!);
  await waitFor(() => expect(update).toHaveBeenLastCalledWith({ id, baseRevision: 1, name: "Release review" }, expect.anything()));
  await screen.findByText("Release review");
  fireEvent.click(screen.getByRole("button", { name: "Pin space tab" }));
  await waitFor(() => expect(update).toHaveBeenLastCalledWith({ id, baseRevision: 2, pinned: true }, expect.anything()));
  await screen.findByRole("button", { name: "Unpin space tab" });
  fireEvent.click(screen.getByRole("button", { name: "Delete space" }));
  expect(remove).not.toHaveBeenCalled();
  fireEvent.click(screen.getByRole("button", { name: "Cancel deletion" }));
  expect(remove).not.toHaveBeenCalled();
  fireEvent.click(screen.getByRole("button", { name: "Delete space" }));
  fireEvent.click(screen.getByRole("button", { name: "Confirm delete space" }));
  await screen.findByText("Removed");
  expect(remove).toHaveBeenCalledExactlyOnceWith({ id, baseRevision: 3 }, expect.anything());
});

it("keeps a focused rename draft across Space revisions and a write conflict", async () => {
  const id = "4844a161-accc-4fb9-86fd-cc1029af3d9d";
  let space: StudioSpace = {
    id, revision: 1, name: "Release queue", color: null, placement: { kind: "all" }, pinned: false, linkedProject: null,
    source: { kind: "created" }, updatedAt: new Date().toISOString(),
  };
  const update = vi.fn(async () => { throw new MatrixClientError("conflict"); });
  const client = { list: async () => ({ spaces: [space] }), update } as unknown as StudioSpacesSdk;
  const controller = createStudioSpacesController();
  controller.bind("owner", client);
  await controller.refresh();
  const createActionsForSpace = createStudioSpacePageInlineActions({
    controller, authorityKey: "owner-session", folderAction: () => undefined, onCreated: vi.fn(),
  });
  function Page() {
    const { spaces } = useSyncExternalStore(controller.subscribe, controller.getSnapshot);
    return <StudioScopePageContext.Provider value={{
      sources: { computers: [], now: 0, ownerSpaces: { spaces, computers: {} } },
      onOpen: vi.fn(), createActionsForSpace, ownerSpacesController: controller,
    }}>
      <StudioSpacePageSurface tabRef={{ kind: "builtin", computerId: "local", path: "__space__", params: { space: studioScopeToken(`user:${id}`) } }} />
    </StudioScopePageContext.Provider>;
  }
  render(<Page />);
  fireEvent.click(screen.getByRole("button", { name: "Rename space" }));
  const input = screen.getByRole("textbox", { name: "Space name" });
  fireEvent.change(input, { target: { value: "Release review" } });
  space = { ...space, revision: 2, pinned: true };
  await act(() => controller.refresh());
  expect(screen.getByRole("textbox", { name: "Space name" })).toBe(input);
  expect(input).toHaveValue("Release review");
  expect(input).toHaveFocus();
  fireEvent.submit(input.closest("form")!);
  await screen.findByRole("alert");
  expect(input).toHaveValue("Release review");
  expect(input).toHaveFocus();
  fireEvent.keyDown(input, { key: "Escape" });
  expect(screen.getByRole("button", { name: "Rename space" })).toHaveFocus();
  expect(screen.queryByRole("textbox", { name: "Space name" })).toBeNull();
  expect(update).toHaveBeenCalledOnce();
});

it.each([
  { repoKey: "github.com/owner/release", current: true },
  { repoKey: null, current: true },
  { repoKey: "github.com/owner/release", current: false },
  { repoKey: "github.com/owner/release", current: true, coverDuringRefresh: true },
])("links the selected folder using proof $repoKey, current $current, covered $coverDuringRefresh", async ({ repoKey, current, coverDuringRefresh }) => {
  const id = "4844a161-accc-4fb9-86fd-cc1029af3d9d";
  const computerId = "computer:main";
  const computer = { kind: "runtime", runtimeSlot: "primary" } as const;
  const space: StudioSpace = {
    id, revision: 1, name: "Release queue", color: null, placement: { kind: "all" }, pinned: false, linkedProject: null,
    source: { kind: "created" }, updatedAt: new Date().toISOString(),
  };
  const update = vi.fn(async (input: StudioSpaceUpdateInput) => ({ ...space, ...input, revision: 2 }));
  const resolveProjectRepo = vi.fn(async () => ({ repoKey, isCurrent: () => current }));
  const list = vi.fn(async () => ({ spaces: [space] }));
  const client = { list, update } as unknown as StudioSpacesSdk;
  const controller = createStudioSpacesController();
  controller.bind("owner", client);
  await controller.refresh();
  const refresh = Promise.withResolvers<{ spaces: StudioSpace[] }>();
  if (coverDuringRefresh) {
    list.mockRejectedValueOnce(new Error("offline"));
    await expect(controller.refresh()).rejects.toThrow("offline");
    list.mockReturnValueOnce(refresh.promise);
  }
  const controls = (active: boolean) => <ul><StudioSpaceSettingsControls space={space} controller={controller}
    active={active} resolveProjectRepo={resolveProjectRepo} sources={{
    computers: [{
      id: computerId, label: "Main", kind: "matrix", connection: "connected",
      terminals: [], projects: [{ id: "release", name: "Release", folder: "projects/release", repo: "unverified/ignored" }],
    }], now: 0, ownerSpaces: { spaces: [space], computers: { [computerId]: computer } },
  }} /></ul>;
  const view = render(controls(true));
  fireEvent.keyDown(screen.getByRole("button", { name: "Link project" }), { key: "ArrowDown" });
  const project = await screen.findByRole("menuitem", { name: "Release · Main" });
  await act(async () => fireEvent.click(project));

  if (coverDuringRefresh) {
    expect(list).toHaveBeenCalledTimes(3);
    view.rerender(controls(false));
    await act(async () => refresh.resolve({ spaces: [space] }));
    expect(resolveProjectRepo).not.toHaveBeenCalled();
    expect(update).not.toHaveBeenCalled();
    return;
  }
  const folder = { computer, path: "projects/release" };
  expect(resolveProjectRepo).toHaveBeenCalledExactlyOnceWith(folder, expect.any(AbortSignal));
  if (current) {
    expect(update).toHaveBeenCalledExactlyOnceWith({
      id, baseRevision: 1, linkedProject: { folder, ...(repoKey ? { repoKey } : {}) },
    }, expect.anything());
  } else expect(update).not.toHaveBeenCalled();
});
