import { StudioSpaceSchema, type StudioSpaceCreateInput } from "@matrix-os/contracts/studio";
import { describe, expect, it, vi } from "vitest";
import * as studio from "@matrix-os/ui/studio";

const linked = StudioSpaceSchema.parse({
  id: "c885cb0f-1aa1-46c8-b5d7-15f9b9fb527a",
  revision: 1,
  name: "Team",
  color: null,
  placement: { kind: "computer", computer: { kind: "runtime", runtimeSlot: "owned-12345678" } },
  linkedProject: { folder: { computer: { kind: "runtime", runtimeSlot: "owned-12345678" }, path: "projects/customer" } },
  pinned: false,
  source: { kind: "created" },
  updatedAt: "2026-12-11T12:00:00Z",
});
const created = { ...linked, id: "f3f53f4f-79a1-4a2f-9f06-2c6bb1d45a15", name: "Planning" };
const place = { computerId: "computer:owned-12345678", parentFolder: "projects/customer" };

describe("97.3 and sidebar Space create mode", () => {
  it("uses the bound placement and exact linked folder and reuses the request ID on a retry", async () => {
    const create = vi.fn<(input: StudioSpaceCreateInput, options: { signal?: AbortSignal; canDispatch?: () => boolean }) => Promise<typeof created>>()
      .mockRejectedValueOnce(new Error("offline")).mockResolvedValue(created);
    const onCreated = vi.fn();
    const authority = Symbol("owner");
    const mode = studio.createStudioSpaceInlineMode?.({
      controller: { create, captureAuthority: () => authority },
      scope: { placement: linked.placement, linkedProject: linked.linkedProject },
      onCreated,
    });
    expect(mode).toBeDefined();
    const signal = new AbortController().signal;
    await expect(mode!.submit("  Planning  ", place, signal)).resolves.toMatchObject({ ok: false });
    await expect(mode!.submit("Planning", place, signal)).resolves.toEqual({ ok: true });
    expect(create.mock.calls[0]?.[0]).toEqual(create.mock.calls[1]?.[0]);
    expect(create).toHaveBeenLastCalledWith({
      requestId: expect.stringMatching(/^[\da-f-]{36}$/i), name: "Planning",
      placement: linked.placement, linkedProject: linked.linkedProject,
    }, { signal, canDispatch: expect.any(Function) });
    expect(onCreated).toHaveBeenCalledExactlyOnceWith(created);
  });

  it("refuses a retired owner before dispatch and suppresses navigation after a late success", async () => {
    const before = Symbol("owner");
    const after = Symbol("replacement");
    let active = before;
    let complete: (result: typeof created) => void = () => undefined;
    const create = vi.fn(() => new Promise<typeof created>((resolve) => { complete = resolve; }));
    const onCreated = vi.fn();
    const mode = studio.createStudioSpaceInlineMode?.({ controller: { create, captureAuthority: () => active }, onCreated });
    expect(mode).toBeDefined();
    const signal = new AbortController().signal;
    const pending = mode!.submit("Planning", place, signal);
    active = after;
    complete(created);
    await expect(pending).resolves.toMatchObject({ ok: false });
    await expect(mode!.submit("After a switch", place, signal)).resolves.toMatchObject({ ok: false });
    expect(create).toHaveBeenCalledOnce();
    expect(onCreated).not.toHaveBeenCalled();
  });

  it("uses the persisted record ID and linked folder even when another space has the same display name", async () => {
    const sameName = { ...created, name: linked.name, linkedProject: null };
    const create = vi.fn(async () => created);
    const controller = {
      captureAuthority: () => authority,
      getSnapshot: () => ({ status: "ready" as const, spaces: [sameName, linked] }),
      create,
    };
    const authority = Symbol("owner");
    const folderAction = vi.fn(() => undefined);
    const onCreated = vi.fn();
    const actionsFor = studio.createStudioSpacePageInlineActions({ controller, authorityKey: "owner-1", folderAction, onCreated });
    expect(actionsFor("proj:Team")).toEqual({});
    expect(actionsFor(`user:${sameName.id}`).folder).toBeUndefined();
    expect(folderAction).not.toHaveBeenCalled();
    const actions = actionsFor(`user:${linked.id}`);
    expect(folderAction).toHaveBeenCalledExactlyOnceWith(linked.linkedProject?.folder, expect.any(Function));
    const signal = new AbortController().signal;
    await expect(actions.space?.mode.submit("Planning", actions.space.place, signal)).resolves.toEqual({ ok: true });
    expect(create).toHaveBeenCalledWith(expect.objectContaining({ linkedProject: linked.linkedProject, placement: linked.placement }),
      { signal, canDispatch: expect.any(Function) });
    expect(onCreated).toHaveBeenCalledExactlyOnceWith(created);
  });

  it("does not submit a page's create after a newer linked-folder revision replaces its scope", async () => {
    const create = vi.fn(async () => created);
    const authority = Symbol("owner");
    let record = linked;
    const controller = { create, captureAuthority: () => authority, getSnapshot: () => ({ status: "ready" as const, spaces: [record] }) };
    const actionsFor = studio.createStudioSpacePageInlineActions({
      controller, authorityKey: "owner-1", folderAction: () => undefined, onCreated: vi.fn(),
    });
    const action = actionsFor(`user:${linked.id}`).space!;
    record = { ...linked, revision: 2, linkedProject: null };
    await expect(action.mode.submit("Planning", action.place, new AbortController().signal)).resolves.toMatchObject({ ok: false });
    expect(create).not.toHaveBeenCalled();
  });

  it("does not dispatch a queued create when an earlier write changes the linked Space revision", async () => {
    const controller = studio.createStudioSpacesController();
    const revised = { ...linked, revision: 2, linkedProject: null };
    const updateReply = Promise.withResolvers<typeof revised>();
    const updateStarted = Promise.withResolvers<void>();
    const create = vi.fn(async () => created);
    controller.bind("owner", {
      list: async () => ({ spaces: [linked] }),
      update: async () => {
        updateStarted.resolve();
        return updateReply.promise;
      },
      create,
      delete: vi.fn(),
      setMembership: vi.fn(),
      members: vi.fn(),
      mapHerdr: vi.fn(),
      importLegacy: vi.fn(),
    });
    await controller.refresh();
    const onCreated = vi.fn();
    const actionsFor = studio.createStudioSpacePageInlineActions({
      controller, authorityKey: "owner", folderAction: () => undefined, onCreated,
    });
    const action = actionsFor(`user:${linked.id}`).space!;
    const updating = controller.update({ id: linked.id, baseRevision: linked.revision, linkedProject: null });
    await updateStarted.promise;
    const creating = action.mode.submit("Planning", action.place, new AbortController().signal);
    updateReply.resolve(revised);
    await updating;
    await expect(creating).resolves.toMatchObject({ ok: false });
    expect(create).not.toHaveBeenCalled();
    expect(onCreated).not.toHaveBeenCalled();
    expect(controller.getSnapshot().spaces).toEqual([revised]);
  });
});
