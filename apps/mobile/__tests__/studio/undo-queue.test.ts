import { UNDO_WINDOW_MS, createUndoQueue } from "../../lib/studio/undo-queue";

describe("archive Undo (M2.10, MB-S3)", () => {
  beforeEach(() => jest.useFakeTimers());
  afterEach(() => jest.useRealTimers());

  it("sends only after the 5 s window closes", async () => {
    const commit = jest.fn(async () => undefined);
    const queue = createUndoQueue({ commit, onFailure: jest.fn() });
    queue.schedule("s1", { id: "s1" });
    await jest.advanceTimersByTimeAsync(UNDO_WINDOW_MS - 1);
    expect(commit).not.toHaveBeenCalled();
    await jest.advanceTimersByTimeAsync(1);
    expect(commit).toHaveBeenCalledWith({ id: "s1" });
  });

  it("Undo inside the window sends nothing", async () => {
    const commit = jest.fn(async () => undefined);
    const queue = createUndoQueue({ commit, onFailure: jest.fn() });
    queue.schedule("s1", { id: "s1" });
    expect(queue.undo("s1")).toBe(true);
    await jest.advanceTimersByTimeAsync(UNDO_WINDOW_MS * 2);
    expect(commit).not.toHaveBeenCalled();
    expect(queue.undo("s1")).toBe(false);
  });

  it("hands a failed send back so the row returns", async () => {
    const onFailure = jest.fn();
    const queue = createUndoQueue({ commit: async () => { throw new Error("500"); }, onFailure });
    queue.schedule("s1", { id: "s1" });
    await jest.advanceTimersByTimeAsync(UNDO_WINDOW_MS);
    expect(onFailure).toHaveBeenCalledWith({ id: "s1" });
  });

  it("flush sends everything at once when the app goes to the background", async () => {
    const commit = jest.fn(async (_item: string) => undefined);
    const queue = createUndoQueue({ commit, onFailure: jest.fn() });
    queue.schedule("a", "a");
    queue.schedule("b", "b");
    await queue.flush();
    expect(commit.mock.calls.map(([item]) => item)).toEqual(["a", "b"]);
    expect(queue.pending()).toEqual([]);
  });
});
