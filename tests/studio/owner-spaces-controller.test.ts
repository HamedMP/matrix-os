import { describe, expect, it, vi } from "vitest";
import * as studio from "@matrix-os/ui/studio";

const record = { id: "fe34e9de-c642-4d97-a30b-12075d85f104", name: "Release", pinned: false, revision: 1 };
const item = { kind: "chat", computer: { kind: "runtime", runtimeSlot: "primary" }, chatId: "release" } as const;
const membership = { spaceId: record.id, item, present: true };

function deferred<Value>() {
  let resolve!: (value: Value) => void;
  const promise = new Promise<Value>((done) => { resolve = done; });
  return { promise, resolve };
}

function port() {
  return {
    list: vi.fn(async (_input: Record<string, never>, _options: { signal: AbortSignal }) => ({ spaces: [record] })),
    members: vi.fn(async (_input: { items: (typeof item)[] }, _options: { signal: AbortSignal }) => ({ memberships: [membership] })),
    update: vi.fn(async (_input: { id: string; baseRevision: number; pinned: boolean }, _options: { signal: AbortSignal }) => ({ ...record, revision: 2, pinned: true })),
  };
}

describe("owner Space controller", () => {
  it("pins the loaded revision and only projects the acknowledged record", async () => {
    const controller = studio.createStudioSpacesController<typeof record, typeof item, typeof membership>();
    const client = port();
    const response = deferred<typeof record>();
    client.update.mockReturnValueOnce(response.promise);
    controller.bind("owner:session", client);
    await controller.refresh();
    const pending = controller.setPinned(`user:${record.id}`, true);
    await vi.waitFor(() => expect(client.update).toHaveBeenCalledWith({ id: record.id, baseRevision: 1, pinned: true }, { signal: expect.any(AbortSignal) }));
    expect(controller.getSnapshot().spaces).toEqual([record]);
    const updated = { ...record, name: "Release renamed", revision: 2, pinned: true };
    response.resolve(updated);
    await expect(pending).resolves.toEqual(updated);
    expect(controller.getSnapshot().spaces).toEqual([updated]);
    client.update.mockRejectedValueOnce(new Error("Revision conflict"));
    await expect(controller.setPinned(`user:${record.id}`, false)).rejects.toThrow("Revision conflict");
    expect(client.update.mock.calls[1]?.[0]).toEqual({ id: record.id, baseRevision: 2, pinned: false });
    expect(controller.getSnapshot().spaces).toEqual([updated]);
  });

  it("ignores retired owner list, membership and pin replies after binding replacement", async () => {
    const controller = studio.createStudioSpacesController<typeof record, typeof item, typeof membership>();
    const first = port();
    const second = port();
    const oldList = deferred<{ spaces: (typeof record)[] }>();
    const oldMembers = deferred<{ memberships: (typeof membership)[] }>();
    const oldPin = deferred<typeof record>();
    controller.bind("same-owner:first-session", first);
    await controller.refresh();
    first.list.mockReturnValueOnce(oldList.promise);
    first.members.mockReturnValueOnce(oldMembers.promise);
    first.update.mockReturnValueOnce(oldPin.promise);
    const staleList = controller.refresh();
    const staleMembers = expect(controller.members([item])).rejects.toMatchObject({ name: "AbortError" });
    const staleUpdate = expect(controller.setPinned(`user:${record.id}`, true)).rejects.toMatchObject({ name: "AbortError" });
    await vi.waitFor(() => expect(first.update).toHaveBeenCalledTimes(1));
    const freshRecord = { ...record, name: "Fresh session" };
    second.list.mockResolvedValueOnce({ spaces: [freshRecord] });
    controller.bind("same-owner:replacement-session", second);
    expect(controller.getSnapshot().spaces).toEqual([]);
    await controller.refresh();
    oldList.resolve({ spaces: [record] });
    oldMembers.resolve({ memberships: [membership] });
    oldPin.resolve({ ...record, pinned: true, revision: 2 });
    await Promise.all([staleList, staleMembers, staleUpdate]);
    expect(controller.getSnapshot().spaces).toEqual([freshRecord]);
    expect(first.list.mock.calls[1]?.[1].signal.aborted).toBe(true);
    expect(first.members.mock.calls[0]?.[1].signal.aborted).toBe(true);
  });

  it("leaves a late same-owner list behind the acknowledged update and batches exact membership reads", async () => {
    const controller = studio.createStudioSpacesController<typeof record, typeof item, typeof membership>();
    const client = port();
    controller.bind("owner:session", client);
    await controller.refresh();
    const oldList = deferred<{ spaces: (typeof record)[] }>();
    client.list.mockReturnValueOnce(oldList.promise);
    const pending = controller.refresh();
    await controller.setPinned(`user:${record.id}`, true);
    oldList.resolve({ spaces: [record] });
    await pending;
    expect(controller.getSnapshot().spaces[0]?.pinned).toBe(true);
    const items = Array.from({ length: 31 }, (_, index) => ({ ...item, chatId: `${item.chatId}-${index}` as typeof item.chatId }));
    await controller.members(items);
    expect(client.members.mock.calls.map(([input]) => input.items)).toEqual([items.slice(0, 30), items.slice(30)]);
  });
});

it("uses exact member identities for the active Space while retaining empty owner records", () => {
  const mainRow = { type: "chat", key: "chat:main:release", depth: 1, pinned: false, chat: { id: "release", title: "Main release", status: "idle" } } as const;
  const otherRow = { ...mainRow, key: "chat:other:release", chat: { ...mainRow.chat, title: "Other release" } };
  const otherItem = { ...item, computer: { ...item.computer, runtimeSlot: "other" } };
  const empty = { ...record, id: "8f27a65d-10c5-4765-a23e-94a56ad3e6d6", name: "Empty" };
  const projected = studio.projectStudioOwnerSpaces({
    spaces: [record, empty],
    items: [{ row: mainRow, item }, { row: otherRow, item: otherItem }],
    memberships: [membership, { ...membership, item: otherItem, present: false }, { ...membership, spaceId: "unknown" }],
    itemKey: (value) => `${value.computer.runtimeSlot}:${value.chatId}`,
  });
  expect(projected).toEqual([
    { id: `user:${record.id}`, label: record.name, pinned: false, rows: [mainRow] },
    { id: `user:${empty.id}`, label: empty.name, pinned: false, rows: [] },
  ]);
});

it("cancels a superseded membership read before dispatching its next batch", async () => {
  const controller = studio.createStudioSpacesController<typeof record, typeof item, typeof membership>();
  const client = port();
  const firstBatch = deferred<{ memberships: (typeof membership)[] }>();
  client.members.mockReturnValueOnce(firstBatch.promise);
  controller.bind("owner:session", client);
  const request = new AbortController();
  const items = Array.from({ length: 31 }, () => item);
  const result = expect(controller.members(items, request.signal)).rejects.toMatchObject({ name: "AbortError" });
  await vi.waitFor(() => expect(client.members).toHaveBeenCalledTimes(1));
  request.abort();
  firstBatch.resolve({ memberships: [membership] });
  await result;
  expect(client.members).toHaveBeenCalledTimes(1);
});

it("retains a newer focus catalog revision delivered after the pin acknowledgement", async () => {
  const controller = studio.createStudioSpacesController<typeof record, typeof item, typeof membership>();
  const client = port();
  const ack = deferred<typeof record>();
  const latestList = deferred<{ spaces: (typeof record)[] }>();
  controller.bind("owner:session", client);
  await controller.refresh();
  client.update.mockReturnValueOnce(ack.promise);
  const pendingPin = controller.setPinned(`user:${record.id}`, true);
  await vi.waitFor(() => expect(client.update).toHaveBeenCalledOnce());
  client.list.mockReturnValueOnce(latestList.promise);
  const focusRefresh = controller.refresh();
  ack.resolve({ ...record, revision: 2, pinned: true });
  await pendingPin;
  expect(controller.getSnapshot().spaces[0]?.revision).toBe(2);
  const newer = { ...record, revision: 3, name: "Renamed elsewhere" };
  latestList.resolve({ spaces: [newer] });
  await focusRefresh;
  expect(controller.getSnapshot().spaces).toEqual([newer]);
});
