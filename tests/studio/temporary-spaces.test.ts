import { MatrixClientError } from "@matrix-os/client";
import { describe, expect, it, vi } from "vitest";
import { createStudioSpacesController, type StudioSpacesSdk } from "../../packages/ui/src/studio/shell/studio-spaces";
import { libraryLaunch } from "../../packages/ui/src/studio/model/library-launch";

const machine = { kind: "native", deviceId: "f9127e66-72e3-40d0-9ee1-62498e782ed6", sshHost: null } as const;
const create = {
  requestId: "b9127e66-72e3-40d0-9ee1-62498e782ed6",
  name: "Planning",
  placement: { kind: "computer", computer: machine },
} as const;

describe("Library with an older platform", () => {
  it("only offers temporary work when the Spaces operation is absent and the owner opts in", async () => {
    const c = createStudioSpacesController();
    expect(c.startTemporary()).toBe(false);
    for (const code of ["denied", "unauthorized", "timeout", "offline"] as const) {
      c.bind("a", { list: vi.fn().mockRejectedValue(new MatrixClientError(code)) } as unknown as StudioSpacesSdk);
      await expect(c.refresh()).rejects.toThrow();
      expect(c.startTemporary()).toBe(false);
    }
  });
  it("keeps membership and computer while focused, never syncs temporary work and clears data on owner change", async () => {
    const c = createStudioSpacesController();
    const server = { list: vi.fn().mockRejectedValue(new MatrixClientError("not_found")), create: vi.fn() };
    const sdk = server as unknown as StudioSpacesSdk;
    c.bind("a", sdk);
    await expect(c.refresh()).rejects.toThrow();
    expect(c.getSnapshot().status).toBe("unavailable");
    expect(c.startTemporary()).toBe(true);
    const s = await c.create(create);
    const item = { kind: "chat", computer: machine, chatId: "thread-1" } as const;
    const v2 = await c.setMembership({ id: s.id, baseRevision: s.revision, item, present: true });
    await expect(c.update({ id: s.id, baseRevision: s.revision, name: "Old" })).rejects.toThrow();
    await c.update({ id: s.id, baseRevision: v2.revision, name: "Review" });
    await c.refresh();
    expect(c.isBound("a", sdk)).toBe(true);
    expect(c.getSnapshot()).toMatchObject({ temporary: true, spaces: [{ name: "Review", linkedProject: null }] });
    expect(
      libraryLaunch(
        { kind: "space", id: "user:" + s.id },
        { spaces: c.getSnapshot().spaces, computers: { local: machine } },
        "main",
      ),
    ).toEqual({ computerId: "local" });
    expect(await c.members([item])).toEqual([{ spaceId: s.id, item, present: true }]);
    expect(server.create).not.toHaveBeenCalled();
    expect(server.list).toHaveBeenCalledTimes(1);
    c.bind("b", sdk);
    expect(c.getSnapshot()).toEqual({ spaces: [], status: "loading" });
    expect(c.startTemporary()).toBe(false);
  });
});
