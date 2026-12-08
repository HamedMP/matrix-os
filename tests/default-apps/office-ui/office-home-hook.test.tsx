// @vitest-environment jsdom
/**
 * useOfficeHome / useOfficeHomeFlag against a controllable fake bridge (Codex round 3):
 * stale list replies, several removals, pin-choice tokens, and transient recheck errors.
 */
import { act, cleanup, renderHook, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { MatrixOSOfficeHome, OfficeHomeItem } from "../../../home/apps/_shared/matrix-os";
import { clearOfficeHomeMemory, useOfficeHome, useOfficeHomeFlag } from "../../../home/apps/_shared/office-ui/home/office-home-client";

afterEach(() => { cleanup(); clearOfficeHomeMemory(); vi.restoreAllMocks(); vi.useRealTimers(); });

function row(path: string, extra: Partial<OfficeHomeItem> = {}): OfficeHomeItem {
  return {
    id: `id-${path}`, app: "docs", path, name: path.split("/").at(-1)!, source: "matrix_home", sourceLabel: "Matrix home",
    lastOpenedAt: "2026-12-01T00:00:00.000Z", lastEditedAt: null, lastEditedBy: null, pinnedAt: null, anchor: null,
    revisionCount: null, trackChanges: null, state: "ok", revision: 1, ...extra,
  } as OfficeHomeItem;
}

function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((done) => { resolve = done; });
  return { promise, resolve };
}

const counts = { pinned: 0, shared: null, org: null, trash: null };
const page = (items: OfficeHomeItem[]) => ({ items, nextCursor: null, counts, asOf: new Date().toISOString() });
const bridgeError = (code: string) => Object.assign(new Error(code), { name: "OfficeHomeBridgeError", code });

describe("useOfficeHome reconciliation", () => {
  // Fault: a list read that started before a removal resolved after it and put the card back.
  it("keeps a removed card gone when an older list reply lands after the removal", async () => {
    const a = row("Documents/a.docx");
    const b = row("Documents/b.docx");
    const replies: Array<ReturnType<typeof deferred<ReturnType<typeof page>>>> = [];
    const officeHome = {
      list: vi.fn(() => { const next = deferred<ReturnType<typeof page>>(); replies.push(next); return next.promise; }),
      remove: vi.fn(async () => ({ removed: true, revision: 2 })),
    } as unknown as MatrixOSOfficeHome;
    const { result } = renderHook(() => useOfficeHome(officeHome, "stale"));
    await act(async () => { replies[0]!.resolve(page([a, b])); replies[1]!.resolve(page([])); });
    act(() => { result.current.reload(); });
    // The reload's read captured `a` before it was removed.
    act(() => { result.current.remove(result.current.items.find((item) => item.id === a.id)!); });
    await waitFor(() => expect(result.current.removed?.id).toBe(a.id));
    await act(async () => { replies[2]!.resolve(page([a, b])); replies[3]!.resolve(page([])); });
    expect(result.current.items.map((item) => item.id)).toEqual([b.id]);
  });

  // Fault: a second removal replaced the first one's Undo at once.
  it("keeps each removal undoable for its own window", async () => {
    const a = row("Documents/a.docx");
    const b = row("Documents/b.docx");
    const restore = vi.fn(async () => ({ item: a }));
    const officeHome = {
      list: vi.fn(async ({ view }: { view: string }) => page(view === "pinned" ? [] : [a, b])),
      remove: vi.fn(async ({ id }: { id: string }) => ({ removed: true, revision: id === a.id ? 2 : 5 })),
      restore,
    } as unknown as MatrixOSOfficeHome;
    const { result } = renderHook(() => useOfficeHome(officeHome, "two"));
    await waitFor(() => expect(result.current.items).toHaveLength(2));
    act(() => { result.current.remove(a); });
    await waitFor(() => expect(result.current.removed?.id).toBe(a.id));
    act(() => { result.current.remove(b); });
    await waitFor(() => expect(result.current.removed?.id).toBe(b.id));
    act(() => { result.current.undoRemove(); });
    // b's Undo was used; a's is still offered.
    await waitFor(() => expect(result.current.removed?.id).toBe(a.id));
    act(() => { result.current.undoRemove(); });
    await waitFor(() => expect(restore).toHaveBeenCalledTimes(2));
    expect(restore.mock.calls.map(([input]) => (input as { id: string }).id)).toEqual([b.id, a.id]);
  });

  // Fault: a second conflict on the same row reused the first lookup's token, so the cancelled
  // keep mine could win and send the old choice.
  it("never lets a cancelled keep mine win after a later conflict on the same row", async () => {
    const a = row("Documents/a.docx");
    const lookups: Array<ReturnType<typeof deferred<ReturnType<typeof page>>>> = [];
    let listCalls = 0;
    const pins: Array<{ pinned: boolean }> = [];
    const officeHome = {
      list: vi.fn(() => {
        listCalls++;
        if (listCalls <= 2) return Promise.resolve(page(listCalls === 1 ? [a] : []));
        const next = deferred<ReturnType<typeof page>>(); lookups.push(next); return next.promise;
      }),
      pin: vi.fn(async (input: { pinned: boolean }) => { pins.push(input); throw bridgeError("conflict"); }),
    } as unknown as MatrixOSOfficeHome;
    const { result } = renderHook(() => useOfficeHome(officeHome, "tokens"));
    await waitFor(() => expect(result.current.items).toHaveLength(1));
    act(() => { result.current.togglePin(a); });
    await waitFor(() => expect(result.current.conflicts).toEqual([a.id]));
    act(() => { result.current.keepMine(a.id); }); // lookup 1 (choice: pin)
    act(() => { result.current.useTheirs(a.id); }); // cancels lookup 1; reload starts its own reads
    act(() => { result.current.togglePin(a); });
    await waitFor(() => expect(result.current.conflicts).toEqual([a.id]));
    const cancelled = lookups.splice(0);
    act(() => { result.current.keepMine(a.id); }); // lookup 2, a fresh choice
    pins.length = 0;
    // The cancelled lookup resolves first: it must send nothing.
    await act(async () => { for (const lookup of cancelled) lookup.resolve(page([a])); });
    expect(pins).toEqual([]);
  });
});

describe("useOfficeHome round 4 (Codex)", () => {
  // Fault: a removed file reopened elsewhere (newer revision) stayed hidden after a reload.
  it("shows a removed file again once a reload returns a newer revision of it", async () => {
    const a = row("Documents/a.docx");
    let recent = [a];
    const officeHome = {
      list: vi.fn(async ({ view }: { view: string }) => page(view === "pinned" ? [] : recent)),
      remove: vi.fn(async () => ({ removed: true, revision: 2 })),
    } as unknown as MatrixOSOfficeHome;
    const { result } = renderHook(() => useOfficeHome(officeHome, "reopened"));
    await waitFor(() => expect(result.current.items).toHaveLength(1));
    act(() => { result.current.remove(a); });
    await waitFor(() => expect(result.current.removed?.id).toBe(a.id));
    recent = [{ ...a, revision: 3 }];
    act(() => { result.current.reload(); });
    await waitFor(() => expect(result.current.items.map((item) => item.revision)).toEqual([3]));
  });

  // Fault: a pin that failed for a reason other than a conflict rolled back with no message.
  it("says when a pin could not be saved", async () => {
    const a = row("Documents/a.docx");
    vi.spyOn(console, "warn").mockImplementation(() => undefined);
    const officeHome = {
      list: vi.fn(async ({ view }: { view: string }) => page(view === "pinned" ? [] : [a])),
      pin: vi.fn(async () => { throw bridgeError("unavailable"); }),
    } as unknown as MatrixOSOfficeHome;
    const { result } = renderHook(() => useOfficeHome(officeHome, "pinfail"));
    await waitFor(() => expect(result.current.items).toHaveLength(1));
    act(() => { result.current.togglePin(a); });
    await waitFor(() => expect(result.current.removeFailed).toMatch(/Couldn't pin/));
  });
});

describe("useOfficeHomeFlag recheck", () => {
  // Fault: on a host without a feature snapshot, one transient unavailable switched a confirmed home off.
  it("keeps a probe-confirmed home on through a single failed recheck", async () => {
    let answer: () => Promise<unknown> = async () => ({ enabled: true });
    const bridge = { officeHome: { enabled: () => answer() } } as never;
    const { result } = renderHook(() => useOfficeHomeFlag(bridge));
    await waitFor(() => expect(result.current).toBe(true));
    answer = async () => { throw bridgeError("unavailable"); };
    act(() => { window.dispatchEvent(new Event("focus")); });
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(result.current).toBe(true);
  });

  // Fault: one transient `unavailable` on a focus recheck switched an active home off.
  it("keeps a confirmed home on through a single failed recheck", async () => {
    let answer: () => Promise<unknown> = async () => ({ enabled: true });
    const bridge = { features: { office_v2: true }, officeHome: { enabled: () => answer() } } as never;
    const { result } = renderHook(() => useOfficeHomeFlag(bridge));
    await waitFor(() => expect(result.current).toBe(true));
    answer = async () => { throw bridgeError("unavailable"); };
    act(() => { window.dispatchEvent(new Event("focus")); });
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(result.current).toBe(true);
  });
});
