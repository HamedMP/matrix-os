// @vitest-environment jsdom
import React, { useSyncExternalStore } from "react";
import "@testing-library/jest-dom/vitest";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import type { StudioSpace, StudioSpaceUpdateInput } from "@matrix-os/contracts/studio";
import { createStudioSpacesController, type StudioSpacesSdk } from "@matrix-os/ui/studio";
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
