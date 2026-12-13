// @vitest-environment jsdom
import { act, renderHook, waitFor } from "@testing-library/react";
import { expect, it, vi } from "vitest";
import { createStudioSpacesController, type StudioSpacesSdk } from "../../packages/ui/src/studio/shell/studio-spaces";
import { useSpaceTerminalLink } from "../../packages/ui/src/studio/shell/use-space-terminal-link";
import type { SidebarSpaceItemFact } from "../../packages/ui/src/studio/model/sidebar-owner-spaces";

const computer = { kind: "native", deviceId: "f9127e66-72e3-40d0-9ee1-62498e782ed6", sshHost: null } as const;
const id = "b9127e66-72e3-40d0-9ee1-62498e782ed6";
const space = { id, name: "new", revision: 5, placement: { kind: "computer", computer }, linkedProject: null };
const fact: SidebarSpaceItemFact = {
  rowKey: "t:local:t2",
  item: { kind: "native-terminal", computer, address: "t2", createdAtMs: 321 },
};
async function mount() {
  const controller = createStudioSpacesController();
  const setMembership = vi.fn(async () => ({ ...space, revision: 6 }));
  const api = { list: async () => ({ spaces: [space] }), setMembership } as unknown as StudioSpacesSdk;
  controller.bind("owner", api);
  await controller.refresh();
  const notify = vi.fn();
  const hook = renderHook((facts: SidebarSpaceItemFact[]) => useSpaceTerminalLink(controller, facts, notify), {
    initialProps: [] as SidebarSpaceItemFact[],
  });
  return { hook, controller, api, setMembership, notify };
}
it("links only the newly created terminal to its originating Space after the inventory arrives", async () => {
  const { hook, setMembership } = await mount();
  const created = hook.result.current("user:" + id, "local");
  act(() => created("t2"));
  hook.rerender([{ ...fact, rowKey: "t:local:t1" }]);
  expect(setMembership).not.toHaveBeenCalled();
  hook.rerender([fact]);
  await waitFor(() =>
    expect(setMembership).toHaveBeenCalledWith({ id, baseRevision: 5, item: fact.item, present: true }, expect.anything()),
  );
  hook.rerender([fact]);
  expect(setMembership).toHaveBeenCalledOnce();
  hook.unmount();
});
it("discards a late launch after the active account changes", async () => {
  const { hook, setMembership, controller, api } = await mount();
  const created = hook.result.current("user:" + id, "local");
  controller.bind("next", api);
  await controller.refresh();
  act(() => created("t2"));
  hook.rerender([fact]);
  expect(setMembership).not.toHaveBeenCalled();
  hook.unmount();
});
