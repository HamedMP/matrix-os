// @vitest-environment jsdom
import { act, renderHook, waitFor } from "@testing-library/react";
import { beforeEach, expect, it, vi } from "vitest";
import { useBoardWorkspace } from "../../home/apps/whiteboard/src/use-board-workspace";
import type { BoardDraft, BoardSession } from "../../home/apps/whiteboard/src/board-data";

const database = vi.hoisted(() => ({
  listBoards: vi.fn(),
  loadBoard: vi.fn(),
  saveBoard: vi.fn(),
}));
vi.mock("../../home/apps/whiteboard/src/board-data", () => ({
  ...database,
  BoardSaveError: Error,
}));

const board: BoardSession = { id: "board-1", initialData: {}, revision: "initial", persistedAssets: new Set() };
const edits = { elements: [], files: {}, background: "#ffffff" } satisfies BoardDraft;

function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((done) => { resolve = done; });
  return { promise, resolve };
}

beforeEach(() => {
  vi.resetAllMocks();
  database.listBoards.mockResolvedValue({ boards: [{ id: board.id, name: "Planning", createdAt: 1, updatedAt: 1 }], hasMore: false });
  database.loadBoard.mockResolvedValue(board);
});

it("drains queued edits exactly once while two save callers wait for a slow write", async () => {
  const db = {} as Parameters<typeof useBoardWorkspace>[0];
  const { result } = renderHook(() => useBoardWorkspace(db));
  await waitFor(() => expect(result.current.board?.id).toBe(board.id));

  const first = deferred<BoardSession>();
  const second = deferred<BoardSession>();
  database.saveBoard.mockReturnValueOnce(first.promise).mockReturnValue(second.promise);
  let firstDrain!: Promise<boolean>;
  let secondDrain!: Promise<boolean>;
  act(() => {
    result.current.change(board.id, "initial", edits);
    result.current.change(board.id, "first", edits);
    firstDrain = result.current.retry();
    secondDrain = result.current.retry();
    result.current.change(board.id, "second", { ...edits, background: "#eeeeee" });
  });
  await act(async () => { first.resolve({ ...board, revision: "first" }); });
  expect(database.saveBoard).toHaveBeenCalledTimes(2);
  expect(database.saveBoard.mock.calls[1]?.[1]).toMatchObject({ revision: "first" });
  await act(async () => {
    second.resolve({ ...board, revision: "second" });
    await expect(Promise.all([firstDrain, secondDrain])).resolves.toEqual([true, true]);
  });
  expect(result.current.status).toBe("saved");
});

it("allows confirmed deletion of an unsaveable draft and keeps it visible if deletion fails", async () => {
  const remove = vi.fn().mockRejectedValueOnce(new Error("database unavailable")).mockResolvedValueOnce({ ok: true });
  const db = { delete: remove } as unknown as Parameters<typeof useBoardWorkspace>[0];
  const { result } = renderHook(() => useBoardWorkspace(db));
  await waitFor(() => expect(result.current.board?.id).toBe(board.id));

  database.saveBoard.mockRejectedValue(new Error("Scene limit"));
  await act(async () => {
    result.current.change(board.id, "initial", edits);
    result.current.change(board.id, "unsaveable", edits);
    await expect(result.current.retry()).resolves.toBe(false);
    await expect(result.current.remove(board.id)).resolves.toBe(false);
  });
  expect(remove).toHaveBeenCalledTimes(1);
  expect(result.current.board?.id).toBe(board.id);

  database.listBoards.mockResolvedValue({ boards: [], hasMore: false });
  await act(async () => { await expect(result.current.remove(board.id)).resolves.toBe(true); });
  expect(remove).toHaveBeenCalledTimes(2);
  expect(database.saveBoard).toHaveBeenCalledTimes(1);
  expect(result.current.board).toBeNull();
});

it("resumes a queued autosave when the server rejects the board deletion", async () => {
  const db = { delete: vi.fn().mockRejectedValue(new Error("database unavailable")) } as unknown as Parameters<typeof useBoardWorkspace>[0];
  const { result } = renderHook(() => useBoardWorkspace(db));
  await waitFor(() => expect(result.current.board?.id).toBe(board.id));
  database.saveBoard.mockResolvedValue({ ...board, revision: "saved-after-delete" });

  await act(async () => {
    result.current.change(board.id, "initial", edits);
    result.current.change(board.id, "pending", edits);
    await expect(result.current.remove(board.id)).resolves.toBe(false);
  });

  await waitFor(() => expect(result.current.status).toBe("saved"), { timeout: 2000 });
  expect(database.saveBoard).toHaveBeenCalledTimes(1);
});

it("reloads a shared board after a remote edit and retains local work when a notification races with input", async () => {
  let onChange: () => void = () => undefined;
  const onChangeSubscription = vi.fn((_table: string, listener: () => void) => {
    onChange = listener;
    return vi.fn();
  });
  const db = { onChange: onChangeSubscription } as unknown as Parameters<typeof useBoardWorkspace>[0];
  const { result } = renderHook(() => useBoardWorkspace(db, undefined, true));
  await waitFor(() => expect(result.current.board?.revision).toBe("initial"));
  database.loadBoard.mockResolvedValue({ ...board, revision: "remote" });
  act(() => onChange());
  await waitFor(() => expect(result.current.board?.revision).toBe("remote"));

  const read = deferred<BoardSession>();
  database.loadBoard.mockReturnValueOnce(read.promise);
  await act(async () => {
    onChange();
    result.current.change(board.id, "render", edits);
    result.current.change(board.id, "local-input", edits);
    read.resolve({ ...board, revision: "raced" });
  });
  expect(result.current.board?.revision).toBe("remote");
  expect(result.current.status).toBe("pending");
});

it("applies a shared revision notice that arrives before the local save reply", async () => {
  let onChange: () => void = () => undefined;
  const db = { onChange: (_table: string, callback: () => void) => {
    onChange = callback;
    return () => undefined;
  } } as unknown as Parameters<typeof useBoardWorkspace>[0];
  const { result } = renderHook(() => useBoardWorkspace(db, undefined, true));
  await waitFor(() => expect(result.current.board?.revision).toBe("initial"));
  const pending = deferred<BoardSession>();
  database.saveBoard.mockReturnValueOnce(pending.promise);
  database.loadBoard.mockResolvedValue({ ...board, revision: "remote-after-save" });
  let saving!: Promise<boolean>;
  act(() => {
    result.current.change(board.id, "render", edits);
    result.current.change(board.id, "save", edits);
    saving = result.current.retry();
    onChange();
  });
  expect(database.loadBoard).toHaveBeenCalledTimes(1);
  await act(async () => { pending.resolve({ ...board, revision: "own-save" }); await saving; });
  await waitFor(() => expect(result.current.board?.revision).toBe("remote-after-save"));
});

function shape(id: string, version = 1, versionNonce = 1): BoardDraft["elements"][number] {
  return { id, type: "rectangle", version, versionNonce, index: null, isDeleted: false } as BoardDraft["elements"][number];
}

it.each([false, true])("only reconciles a stale shared save when the actors edited different elements (overlap=%s)", async (overlap) => {
  const db = { onChange: () => () => undefined } as unknown as Parameters<typeof useBoardWorkspace>[0];
  const initial = { ...board, initialData: { elements: [shape("original")] } };
  database.loadBoard.mockResolvedValue(initial);
  const { result } = renderHook(() => useBoardWorkspace(db, undefined, true));
  await waitFor(() => expect(result.current.board?.revision).toBe("initial"));
  const oldEditor = result.current.board?.editorId;
  const local = overlap ? [shape("original", 2, 14)] : [shape("original"), shape("local")];
  const remote = overlap ? [shape("original", 2, 11)] : [shape("original"), shape("remote")];
  database.loadBoard.mockResolvedValue({ ...initial, revision: "remote-revision", initialData: { elements: remote } });
  database.saveBoard.mockRejectedValueOnce(Object.assign(new Error("Stale save"), { reason: "conflict" }))
    .mockResolvedValue({ ...initial, revision: "new-revision" });
  await act(async () => {
    result.current.change(board.id, "render", edits);
    result.current.change(board.id, "local", { ...edits, elements: local });
    await expect(result.current.retry()).resolves.toBe(!overlap);
  });
  if (overlap) {
    expect(database.saveBoard).toHaveBeenCalledTimes(1);
    expect(result.current.conflict).toBe(true);
    expect(result.current.board?.revision).toBe("initial");
    return;
  }
  const [, base, merged, options] = database.saveBoard.mock.calls[1];
  expect(base.revision).toBe("remote-revision");
  expect(merged.elements.map(({ id }: { id: string }) => id)).toEqual(["original", "remote", "local"]);
  expect(options.revision).not.toBe(database.saveBoard.mock.calls[0][3].revision);
  expect(result.current.board?.initialData.elements?.map(({ id }) => id)).toEqual(["original", "remote", "local"]);
  expect(result.current.status).toBe("saved");
  act(() => result.current.change(board.id, "late-canvas-event", { ...edits, elements: local }, oldEditor));
  expect(result.current.status).toBe("saved");
});
