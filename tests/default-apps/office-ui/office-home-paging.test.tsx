// @vitest-environment jsdom
/**
 * Home pagination against a gateway whose byte limit returns fewer rows than asked (Codex r10 P1 3),
 * and overlapping Show more requests (Codex r10 P2).
 */
import { act, cleanup, renderHook, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { MatrixOSOfficeHome, OfficeHomeItem } from "../../../home/apps/_shared/matrix-os";
import { clearOfficeHomeMemory, useOfficeHome } from "../../../home/apps/_shared/office-ui/home/office-home-client";

afterEach(() => { cleanup(); clearOfficeHomeMemory(); vi.restoreAllMocks(); });

function row(index: number, extra: Partial<OfficeHomeItem> = {}): OfficeHomeItem {
  const path = `Documents/${"long-folder-name/".repeat(4)}${String(index).padStart(3, "0")}.docx`;
  return {
    id: `id-${index}`, app: "docs", path, name: path.split("/").at(-1)!, source: "matrix_home", sourceLabel: "Matrix home",
    lastOpenedAt: new Date(Date.UTC(2026, 11, 1) - index * 60_000).toISOString(), lastEditedAt: null, lastEditedBy: null,
    pinnedAt: null, anchor: null, revisionCount: null, trackChanges: null, state: "ok", revision: 1, ...extra,
  } as OfficeHomeItem;
}

const counts = { pinned: 0, shared: null, org: null, trash: null };
const bridgeError = (code: string) => Object.assign(new Error(code), { name: "OfficeHomeBridgeError", code });

/** A gateway that fits only `perPage` long rows under its reply byte limit, whatever limit was asked. */
function byteLimited(rows: OfficeHomeItem[], perPage: number) {
  return vi.fn(async ({ view, cursor }: { view: string; cursor?: string }) => {
    if (view === "pinned") return { items: [], nextCursor: null, counts, asOf: "2026-12-01T00:00:00.000Z" };
    const offset = cursor ? Number(cursor.slice(1)) : 0;
    const end = offset + perPage;
    return { items: rows.slice(offset, end), nextCursor: end < rows.length ? `c${end}` : null, counts, asOf: "2026-12-01T00:00:00.000Z" };
  });
}

describe("Office Home byte-limited pages", () => {
  // Fault: the client counted 21 pages as the 500-row home and cleared the cursor at 168 of 175 rows.
  it("reaches every row when the server returns fewer rows per page than asked", async () => {
    const rows = Array.from({ length: 175 }, (_, index) => row(index));
    const bridge = { list: byteLimited(rows, 8) } as unknown as MatrixOSOfficeHome;
    const { result } = renderHook(() => useOfficeHome(bridge, "byte-limited"));
    await waitFor(() => expect(result.current.items).toHaveLength(8));
    for (let guard = 0; guard < 40 && result.current.hasMore.recent; guard++) {
      const before = result.current.items.length;
      await act(async () => result.current.loadMore("recent"));
      await waitFor(() => expect(result.current.items.length).toBeGreaterThan(before));
    }
    expect(result.current.items).toHaveLength(175);
    expect(result.current.hasMore.recent).toBe(false);
  });

  it("refreshes every loaded row after byte-limited Show more", async () => {
    const rows = Array.from({ length: 175 }, (_, index) => row(index));
    const list = byteLimited(rows, 8);
    const bridge = { list } as unknown as MatrixOSOfficeHome;
    const { result } = renderHook(() => useOfficeHome(bridge, "byte-limited-refresh"));
    await waitFor(() => expect(result.current.items).toHaveLength(8));
    for (let guard = 0; guard < 40 && result.current.hasMore.recent; guard++) {
      const before = result.current.items.length;
      await act(async () => result.current.loadMore("recent"));
      await waitFor(() => expect(result.current.items.length).toBeGreaterThan(before));
    }
    list.mockClear();
    act(() => { result.current.reload(); });
    await waitFor(() => expect(list.mock.calls.filter(([input]) => input.view === "recent")).toHaveLength(22));
    expect(result.current.items).toHaveLength(175);
    expect(result.current.hasMore.recent).toBe(false);
  });

  it("stops following a cursor the server repeats", async () => {
    const first = Array.from({ length: 8 }, (_, index) => row(index));
    const list = vi.fn(async ({ view }: { view: string; cursor?: string }) => (view === "pinned"
      ? { items: [], nextCursor: null, counts, asOf: "2026-12-01T00:00:00.000Z" }
      : { items: first, nextCursor: "same", counts, asOf: "2026-12-01T00:00:00.000Z" }));
    const bridge = { list } as unknown as MatrixOSOfficeHome;
    const { result } = renderHook(() => useOfficeHome(bridge, "repeat"));
    await waitFor(() => expect(result.current.hasMore.recent).toBe(true));
    await act(async () => result.current.loadMore("recent"));
    await waitFor(() => expect(result.current.hasMore.recent).toBe(false));
    expect(result.current.items).toHaveLength(8);
  });

  // Fault (Codex r10 P2): a double click asked for the same cursor twice; the late failure showed an
  // error for a page that had already loaded.
  it("sends one Show more per view and cursor and ignores a superseded failure", async () => {
    vi.spyOn(console, "warn").mockImplementation(() => undefined);
    const rows = Array.from({ length: 30 }, (_, index) => row(index));
    let pending: { reject: (error: unknown) => void } | null = null;
    const served = byteLimited(rows, 24);
    const list = vi.fn((input: { view: string; cursor?: string }) => (input.cursor && !pending
      ? new Promise((_, reject) => { pending = { reject }; })
      : served(input)));
    const bridge = { list } as unknown as MatrixOSOfficeHome;
    const { result } = renderHook(() => useOfficeHome(bridge, "show-more-once"));
    await waitFor(() => expect(result.current.items).toHaveLength(24));
    act(() => { result.current.loadMore("recent"); });
    act(() => { result.current.loadMore("recent"); });
    expect(list.mock.calls.filter(([input]) => input.cursor === "c24")).toHaveLength(1);
    act(() => { result.current.reload(); });
    await waitFor(() => expect(list.mock.calls.filter(([input]) => !input.cursor && input.view === "recent")).toHaveLength(2));
    await act(async () => { pending!.reject(bridgeError("unavailable")); });
    expect(result.current.moreFailed).toBeNull();
    await act(async () => result.current.loadMore("recent"));
    await waitFor(() => expect(result.current.items).toHaveLength(30));
  });

  // Fault: keep mine read ten 50-row pages; with byte-limited 8-row pages a row past 80 was "not found".
  it("finds a conflicted row past ten byte-limited pages for keep mine", async () => {
    vi.spyOn(console, "warn").mockImplementation(() => undefined);
    const rows = Array.from({ length: 120 }, (_, index) => row(index));
    const target = rows[100]!;
    const pin = vi.fn().mockRejectedValueOnce(bridgeError("conflict"))
      .mockResolvedValueOnce({ item: { ...target, pinnedAt: target.lastOpenedAt, revision: 2 } });
    const officeHome = { list: byteLimited(rows, 8), pin } as unknown as MatrixOSOfficeHome;
    const { result } = renderHook(() => useOfficeHome(officeHome, "find-row"));
    await waitFor(() => expect(result.current.items).toHaveLength(8));
    act(() => { result.current.togglePin(target); });
    await waitFor(() => expect(result.current.conflicts).toEqual([target.id]));
    act(() => { result.current.keepMine(target.id); });
    await waitFor(() => expect(pin).toHaveBeenCalledTimes(2));
    expect(result.current.pinFailures).toEqual([]);
  });
});
