import { describe, expect, it, vi } from "vitest";
import { studioSpaceRowMenu } from "../../packages/ui/src/studio/shell/space-row-menu";

// Hamed 2026-12-13: a space's colour and name from its right-click menu. Faults caught: a colour saved without the
// current revision, menus on adopted Herdr spaces, and a failed save that says nothing.
const row = (id: string) => ({ key: id, label: "Release", scope: { kind: "space", id } }) as never;

function controller(update = vi.fn().mockResolvedValue(undefined)) {
  return { update, getSnapshot: () => ({ status: "ready", spaces: [{ id: "release", revision: 4, color: null }] }) } as never;
}

describe("space row menu", () => {
  it("saves a colour against the space's current revision and offers Rename on its page", () => {
    const update = vi.fn().mockResolvedValue(undefined);
    const openScope = vi.fn();
    const sections = studioSpaceRowMenu({ controller: controller(update), openScope, onError: vi.fn() })(row("release"))!;
    const colour = sections[0]!.items.find((item) => item.id === "space-color")!;
    colour.children!.find((item) => item.id === "space-color-green")!.onSelect();
    expect(update).toHaveBeenCalledWith({ id: "release", baseRevision: 4, color: "green" });
    sections[0]!.items.find((item) => item.id === "space-rename")!.onSelect();
    expect(openScope).toHaveBeenCalledWith({ kind: "space", id: "release" });
  });

  it("has nothing for a space the owner doesn't own", () => {
    expect(studioSpaceRowMenu({ controller: controller(), onError: vi.fn() })(row("workspace:ci:factory"))).toBeNull();
  });

  it("reports a failed colour save", async () => {
    const onError = vi.fn();
    const sections = studioSpaceRowMenu({ controller: controller(vi.fn().mockRejectedValue(new Error("x"))), onError })(row("release"))!;
    sections[0]!.items[0]!.children![0]!.onSelect();
    await vi.waitFor(() => expect(onError).toHaveBeenCalledWith("Couldn't change the Space colour. Try again."));
  });
});
