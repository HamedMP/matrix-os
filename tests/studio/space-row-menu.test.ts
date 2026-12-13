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
    const sections = studioSpaceRowMenu({ controller: controller(vi.fn().mockRejectedValue(new Error("x"))), onError })(
      row("release"),
    )!;
    sections[0]!.items[0]!.children![0]!.onSelect();
    await vi.waitFor(() => expect(onError).toHaveBeenCalledWith("Couldn't change the Space colour. Try again."));
  });
});

it("links a project to more than one Space and never replaces another folder without asking", async () => {
  const computer = { kind: "runtime", runtimeSlot: "primary" } as const;
  const project = {
    key: "p",
    label: "App",
    path: "dev/app",
    scope: { kind: "project", id: "app", computerId: "main" },
  } as const;
  const update = vi.fn().mockResolvedValue(undefined);
  const existing = { folder: { computer, path: "dev/other" } };
  const spaces = ["Release", "Support", "Other"].map((name, i) => ({
    id: String(i),
    name,
    revision: 2,
    linkedProject: i === 2 ? existing : null,
  }));
  const control = { update, captureAuthority: () => "owner", getSnapshot: () => ({ status: "ready", spaces }) };
  const menu = studioSpaceRowMenu({ controller: control as never, computers: { main: computer }, onError: vi.fn() });
  const choices = menu(project)?.[0]?.items[0]?.children;
  expect(choices?.map((item) => item.label)).toEqual(["Release", "Support", "Other"]);
  expect(choices?.[2]?.disabled).toBe(true);
  choices![0]!.onSelect();
  choices![1]!.onSelect();
  await vi.waitFor(() => expect(update).toHaveBeenCalledTimes(2));
  expect(update.mock.calls.map(([input]) => input)).toEqual(
    ["0", "1"].map((id) => ({ id, baseRevision: 2, linkedProject: { folder: { computer, path: "dev/app" } } })),
  );
  expect(menu({ ...project, path: "../other" })).toBeNull();
});

it("drops a pending project link when the owner changes during repo lookup", async () => {
  let authority = "one";
  const update = vi.fn();
  const control = {
    update,
    captureAuthority: () => authority,
    getSnapshot: () => ({ status: "ready", spaces: [{ id: "a", name: "Writing", revision: 2 }] }),
  };
  const menu = studioSpaceRowMenu({
    controller: control as never,
    computers: { main: { kind: "runtime", runtimeSlot: "primary" } },
    onError: vi.fn(),
    resolveProjectRepo: async () => ({ repoKey: null, isCurrent: () => true }),
  });
  const options = menu({ key: "p", label: "App", path: "app", scope: { kind: "project", id: "p", computerId: "main" } });
  options![0]!.items[0]!.children![0]!.onSelect();
  authority = "two";
  await new Promise((resolve) => setTimeout(resolve, 0));
  expect(update).not.toHaveBeenCalled();
});
