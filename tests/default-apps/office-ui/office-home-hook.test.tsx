// @vitest-environment jsdom
/**
 * useOfficeHome / useOfficeHomeFlag against a controllable fake bridge (Codex round 3):
 * stale list replies, several removals, pin-choice tokens, and transient recheck errors.
 */
import { act, cleanup, fireEvent, render, renderHook, screen, waitFor, within } from "@testing-library/react";
import React from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { MatrixOSOfficeHome, OfficeHomeItem, OfficeHomeThumbnail } from "../../../home/apps/_shared/matrix-os";
import { OfficeHome } from "../../../home/apps/_shared/office-ui/home/OfficeHome";
import { clearOfficeHomeMemory, useOfficeHome, useOfficeHomeFlag, useThumbnails } from "../../../home/apps/_shared/office-ui/home/office-home-client";

afterEach(() => { cleanup(); clearOfficeHomeMemory(); vi.restoreAllMocks(); vi.unstubAllGlobals(); vi.useRealTimers(); });

function row(path: string, extra: Partial<OfficeHomeItem> = {}): OfficeHomeItem {
  return {
    id: `id-${path}`, app: "docs", path, name: path.split("/").at(-1)!, source: "matrix_home", sourceLabel: "Matrix home",
    lastOpenedAt: "2026-12-01T00:00:00.000Z", lastEditedAt: null, lastEditedBy: null, pinnedAt: null, anchor: null,
    revisionCount: null, trackChanges: null, state: "ok", revision: 1, ...extra,
  } as OfficeHomeItem;
}

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (reason: unknown) => void;
  const promise = new Promise<T>((done, fail) => { resolve = done; reject = fail; });
  return { promise, resolve, reject };
}

const counts = { pinned: 0, shared: null, org: null, trash: null };
const page = (items: OfficeHomeItem[], pinned = 0) => ({ items, nextCursor: null, counts: { ...counts, pinned }, asOf: new Date().toISOString() });
const bridgeError = (code: string) => Object.assign(new Error(code), { name: "OfficeHomeBridgeError", code });
const thumbnail: OfficeHomeThumbnail = { kind: "document", lines: [{ role: "body", width: 0.5 }], revisionCount: 0, trackChanges: false };

function renderHome(officeHome: MatrixOSOfficeHome) {
  vi.stubGlobal("React", React);
  const noop = () => undefined;
  function Home() {
    const home = useOfficeHome(officeHome, "docs");
    return <OfficeHome home={home} appName="Docs" kind="document" noun="documents" newLabel="New document"
      titleIcon={null} templates={[]} empty={{ icon: null, headline: "No documents", description: "", primary: { label: "New", onClick: noop } }}
      onOpen={noop} onNew={noop} onOpenPicker={noop} onTemplate={noop} />;
  }
  return render(<Home />);
}

describe("useOfficeHome reconciliation", () => {
  it("rechecks pinned rows and their badge when Recent reports a newer unpin", async () => {
    const pinned = row("Documents/a.docx", { pinnedAt: "2026-12-01T00:00:00.000Z" });
    const unpinned = { ...pinned, pinnedAt: null, revision: 2 };
    const list = vi.fn(async ({ view }: { view: string }) => view === "recent" ? page([unpinned]) : page([]));
    list.mockImplementationOnce(async ({ view }) => view === "pinned" ? page([pinned], 1) : page([unpinned]));
    list.mockImplementationOnce(async ({ view }) => view === "pinned" ? page([pinned], 1) : page([unpinned]));
    const bridge = { list } as unknown as MatrixOSOfficeHome;
    const { result } = renderHook(() => useOfficeHome(bridge, "unpinned"));
    await waitFor(() => expect(result.current.status).toBe("ready"));
    expect(result.current.pinned).toEqual([]);
    expect(result.current.counts?.pinned).toBe(0);
  });

  // Fault (Codex r8 P1 6): another window swapped pin A for pin B, so the count stayed at one. Show more
  // appended A's newer unpinned revision while Pinned still listed A, and nothing reloaded.
  it("reconciles Pinned when a later Recent page shows a newer pin change at the same count", async () => {
    const first = Array.from({ length: 24 }, (_, index) => row(`Documents/${index}.docx`));
    const a = row("Documents/a.docx", { pinnedAt: "2026-12-01T00:00:00.000Z", lastOpenedAt: "2026-11-29T00:00:00.000Z" });
    const b = row("Documents/b.docx", { lastOpenedAt: "2026-11-28T00:00:00.000Z" });
    const aUnpinned = { ...a, pinnedAt: null, revision: 2 };
    const bPinned = { ...b, pinnedAt: "2026-12-02T00:00:00.000Z", revision: 2 };
    let swapped = false;
    const list = vi.fn(async ({ view, cursor }: { view: string; cursor?: string }) => {
      if (view === "pinned") return page([swapped ? bPinned : a], 1);
      if (cursor === "page-two") { swapped = true; return page([aUnpinned, bPinned], 1); }
      return { ...page(first, 1), nextCursor: "page-two" };
    });
    const bridge = { list } as unknown as MatrixOSOfficeHome;
    const { result } = renderHook(() => useOfficeHome(bridge, "swap"));
    await waitFor(() => expect(result.current.pinned.map((item) => item.id)).toEqual([a.id]));
    await act(async () => result.current.loadMore("recent"));
    await waitFor(() => expect(result.current.pinned.map((item) => item.id)).toEqual([bPinned.id]));
    expect(result.current.items.find((item) => item.id === a.id)?.pinnedAt).toBeNull();
    expect(result.current.counts?.pinned).toBe(1);
  });

  // Fault (Codex r9 P1 5): with 25 pins, A was swapped for B ahead of the cursor; appending the unchanged
  // last pin certified a list that still showed A and not B, at the same count.
  it("restarts Pinned when the pin set changed between pages", async () => {
    const pin = (name: string, at: string) => row(`Documents/${name}.docx`, { pinnedAt: at });
    const firstPins = Array.from({ length: 24 }, (_, index) => pin(`p${index}`, `2026-12-01T00:${String(59 - index).padStart(2, "0")}:00.000Z`));
    const a = firstPins[5]!;
    const b = pin("b", "2026-12-02T00:00:00.000Z");
    const last = pin("last", "2026-11-30T00:00:00.000Z");
    let swapped = false;
    const versioned = <T extends object>(reply: T) => ({ ...reply, pinsVersion: swapped ? "v2" : "v1" });
    const list = vi.fn(async ({ view, cursor }: { view: string; cursor?: string }) => {
      if (view === "recent") return versioned(page([]));
      if (cursor === "pins-two") { swapped = true; return versioned(page([last], 25)); }
      const pins = swapped ? [b, ...firstPins.filter((item) => item.id !== a.id)] : firstPins;
      return versioned({ ...page(pins.slice(0, 24), 25), nextCursor: "pins-two" });
    });
    const bridge = { list } as unknown as MatrixOSOfficeHome;
    const { result } = renderHook(() => useOfficeHome(bridge, "pin-version"));
    await waitFor(() => expect(result.current.pinned).toHaveLength(24));
    await act(async () => result.current.loadMore("pinned"));
    await waitFor(() => expect(result.current.pinned.map((item) => item.id)).toContain(b.id));
    expect(result.current.pinned.map((item) => item.id)).not.toContain(a.id);
  });

  it("keeps a restored file on the second Recent page after reconciliation", async () => {
    const first = Array.from({ length: 24 }, (_, index) => row(`Documents/${index}.docx`));
    const later = row("Documents/later.docx", { lastOpenedAt: "2026-11-30T00:00:00.000Z" });
    const restored = { ...later, revision: 3 };
    let tail: OfficeHomeItem[] = [later];
    const list = vi.fn(async ({ view, cursor }: { view: string; cursor?: string }) => {
      if (view === "pinned") return page([]);
      if (cursor === "page-two") return page(tail);
      return { ...page(first), nextCursor: "page-two" };
    });
    const officeHome = {
      list,
      remove: async () => { tail = []; return { removed: true, revision: 2 }; },
      restore: async () => { tail = [restored]; return { item: restored }; },
    } as unknown as MatrixOSOfficeHome;
    const { result } = renderHook(() => useOfficeHome(officeHome, "paginated"));
    await waitFor(() => expect(result.current.items).toHaveLength(24));
    await act(async () => result.current.loadMore("recent"));
    expect(result.current.items).toContainEqual(later);
    await act(async () => result.current.remove(later));
    expect(result.current.items).not.toContainEqual(later);
    await act(async () => result.current.undoRemove());
    expect(result.current.items).toContainEqual(restored);
    expect(result.current.items).toHaveLength(25);
    expect(result.current.hasMore.recent).toBe(false);
  });

  it("shows a failed warm refresh with its last checked time and retries instead of showing an empty home", async () => {
    vi.spyOn(console, "warn").mockImplementation(() => undefined);
    const asOf = "2026-12-01T00:00:00.000Z";
    const list = vi.fn(async () => ({ ...page([]), asOf }));
    const officeHome = { list } as unknown as MatrixOSOfficeHome;
    const first = renderHome(officeHome);
    await screen.findByRole("heading", { name: "No documents" });
    first.unmount();
    list.mockRejectedValue(bridgeError("unavailable"));
    renderHome(officeHome);
    const stale = await screen.findByRole("status", { name: "Recent files could not be refreshed" });
    expect(stale.querySelector("time")?.dateTime).toBe(asOf);
    expect(screen.queryByRole("heading", { name: "No documents" })).toBeNull();
    list.mockResolvedValue({ ...page([]), asOf });
    fireEvent.click(within(stale).getByRole("button", { name: "Retry" }));
    await screen.findByRole("heading", { name: "No documents" });
    expect(screen.queryByRole("status", { name: "Recent files could not be refreshed" })).toBeNull();
  });

  // Fault: a list read that started before a removal resolved after it and put the card back.
  it("keeps a removed card gone when an older list reply lands after the removal", async () => {
    const a = row("Documents/a.docx", { pinnedAt: "2026-12-01T00:00:00.000Z" });
    const b = row("Documents/b.docx");
    const replies: Array<ReturnType<typeof deferred<ReturnType<typeof page>>>> = [];
    const officeHome = {
      list: vi.fn(() => { const next = deferred<ReturnType<typeof page>>(); replies.push(next); return next.promise; }),
      remove: vi.fn(async () => ({ removed: true, revision: 2 })),
    } as unknown as MatrixOSOfficeHome;
    const { result } = renderHook(() => useOfficeHome(officeHome, "stale"));
    await act(async () => { replies[0]!.resolve(page([a, b], 1)); replies[1]!.resolve(page([a], 1)); });
    act(() => { result.current.reload(); });
    // The reload's read captured `a` before it was removed.
    act(() => { result.current.remove(result.current.items.find((item) => item.id === a.id)!); });
    await waitFor(() => expect(result.current.removed?.id).toBe(a.id));
    await act(async () => { replies[2]!.resolve(page([a, b], 1)); replies[3]!.resolve(page([a], 1)); });
    expect(result.current.items.map((item) => item.id)).toEqual([b.id]);
    expect(result.current.counts?.pinned).toBeNull();
    await act(async () => { replies[4]!.resolve(page([b])); replies[5]!.resolve(page([])); });
    expect(result.current.counts?.pinned).toBe(0);
  });

  // Fault: a second removal replaced the first one's Undo at once.
  it("keeps each removal undoable for its own window", async () => {
    const a = row("Documents/a.docx");
    const b = row("Documents/b.docx");
    const restore = vi.fn(async ({ id, baseRevision }: { id: string; baseRevision: number }) => ({ item: { ...(id === a.id ? a : b), revision: baseRevision + 1 } }));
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
    expect(restore.mock.calls.map(([input]) => input.id)).toEqual([b.id, a.id]);
  });

  // Fault (Codex r9 P1 1): a remove that timed out committed anyway; the card vanished with no Undo.
  it("offers Undo after an unconfirmed removal that the refreshed list shows took effect", async () => {
    vi.spyOn(console, "warn").mockImplementation(() => undefined);
    const a = row("Documents/a.docx", { revision: 4 });
    let committed = false;
    const restore = vi.fn(async ({ baseRevision }: { baseRevision: number }) => ({ item: { ...a, revision: baseRevision + 1 } }));
    const officeHome = {
      list: vi.fn(async ({ view }: { view: string }) => page(view === "pinned" || committed ? [] : [a])),
      remove: vi.fn(async () => { committed = true; throw bridgeError("unavailable"); }),
      restore,
    } as unknown as MatrixOSOfficeHome;
    const { result } = renderHook(() => useOfficeHome(officeHome, "ambiguous"));
    await waitFor(() => expect(result.current.items).toHaveLength(1));
    act(() => { result.current.remove(a); });
    await waitFor(() => expect(result.current.removed?.id).toBe(a.id));
    expect(result.current.items).toEqual([]);
    act(() => { result.current.undoRemove(); });
    await waitFor(() => expect(restore).toHaveBeenCalledWith({ id: a.id, baseRevision: 5 }));
  });

  // Fault (Codex r10 P1 1): the one refresh after `unavailable` ran before the late COMMIT, still saw the card and dropped the Undo.
  it("asks an unconfirmed removal again under the same operation id and starts Undo once it is confirmed", async () => {
    vi.spyOn(console, "warn").mockImplementation(() => undefined);
    const a = row("Documents/a.docx", { revision: 4 });
    let committed = false;
    const remove = vi.fn<(input: { opId?: string }) => Promise<{ removed: true; revision: number }>>()
      .mockRejectedValueOnce(bridgeError("unavailable"))
      .mockImplementationOnce(async () => { committed = true; return { removed: true, revision: 5 }; });
    const restore = vi.fn(async () => ({ item: { ...a, revision: 6 } }));
    const officeHome = { list: vi.fn(async ({ view }: { view: string }) => page(view === "pinned" || committed ? [] : [a])), remove, restore } as unknown as MatrixOSOfficeHome;
    const { result } = renderHook(() => useOfficeHome(officeHome, "late-commit"));
    await waitFor(() => expect(result.current.items).toHaveLength(1));
    act(() => { result.current.remove(a); });
    await waitFor(() => expect(result.current.removed?.id).toBe(a.id));
    const [first, second] = remove.mock.calls.map(([input]) => input);
    expect(first!.opId).toMatch(/^[0-9a-f-]{36}$/);
    expect(second).toEqual(first);
    expect(result.current.removeFailed).toBeNull();
    act(() => { result.current.undoRemove(); });
    await waitFor(() => expect(restore).toHaveBeenCalledWith({ id: a.id, baseRevision: 5 }));
    // Any other refusal is an answer, not a doubt: it is not asked again.
    remove.mockRejectedValueOnce(bridgeError("conflict"));
    act(() => { result.current.remove({ ...a, id: "id-b" }); });
    await waitFor(() => expect(result.current.removeFailed).toBeTruthy());
    expect(remove).toHaveBeenCalledTimes(3);
  });

  it("offers no Undo when an unconfirmed removal did not take effect", async () => {
    vi.spyOn(console, "warn").mockImplementation(() => undefined);
    const a = row("Documents/a.docx", { revision: 4 });
    const officeHome = {
      list: vi.fn(async ({ view }: { view: string }) => page(view === "pinned" ? [] : [a])),
      remove: vi.fn(async () => { throw bridgeError("unavailable"); }),
      restore: vi.fn(),
    } as unknown as MatrixOSOfficeHome;
    const { result } = renderHook(() => useOfficeHome(officeHome, "not-removed"));
    await waitFor(() => expect(result.current.items).toHaveLength(1));
    act(() => { result.current.remove(a); });
    await waitFor(() => expect(result.current.removeFailed).toBeTruthy());
    await waitFor(() => expect(result.current.items).toHaveLength(1));
    expect(result.current.removed).toBeNull();
  });

  // Fault (Codex r9 P2): a failed Show more looked like nothing happened.
  it("says when Show more failed and retries that page", async () => {
    vi.spyOn(console, "warn").mockImplementation(() => undefined);
    const first = Array.from({ length: 24 }, (_, index) => row(`Documents/${index}.docx`));
    let fail = true;
    const list = vi.fn(async ({ view, cursor }: { view: string; cursor?: string }) => {
      if (view === "pinned") return page([]);
      if (cursor === "page-two") { if (fail) throw bridgeError("unavailable"); return page([row("Documents/late.docx")]); }
      return { ...page(first), nextCursor: "page-two" };
    });
    const bridge = { list } as unknown as MatrixOSOfficeHome;
    const { result } = renderHook(() => useOfficeHome(bridge, "more-fails"));
    await waitFor(() => expect(result.current.items).toHaveLength(24));
    act(() => { result.current.loadMore("recent"); });
    await waitFor(() => expect(result.current.moreFailed).toBe("recent"));
    expect(result.current.items).toHaveLength(24);
    fail = false;
    act(() => { result.current.loadMore("recent"); });
    await waitFor(() => expect(result.current.items).toHaveLength(25));
    expect(result.current.moreFailed).toBeNull();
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
    await waitFor(() => expect(result.current.pinFailures).toEqual([
      expect.objectContaining({ id: a.id, message: expect.stringMatching(/Couldn't pin/) }),
    ]));
  });
});

describe("Office Home round 5 reconciliation", () => {
  it.each(["warm paint", "stale refresh"])("keeps a confirmed removal gone across remount during %s, then accepts a newer reopen", async (phase) => {
    const a = row("Documents/a.docx");
    const refresh = deferred<ReturnType<typeof page>>();
    let read = Promise.resolve(page([a]));
    const officeHome = {
      list: ({ view }: { view: string }) => view === "pinned" ? Promise.resolve(page([])) : read,
      remove: async () => ({ removed: true, revision: 2 }),
    } as unknown as MatrixOSOfficeHome;
    const old = renderHook(() => useOfficeHome(officeHome, "docs"));
    await waitFor(() => expect(old.result.current.items).toEqual([a]));
    act(() => old.result.current.remove(a));
    await waitFor(() => expect(old.result.current.removed).toEqual(a));
    old.unmount();

    read = refresh.promise;
    const { result } = renderHook(() => useOfficeHome(officeHome, "docs"));
    if (phase === "warm paint") expect(result.current.items).toEqual([]);
    await act(async () => refresh.resolve(page([a])));
    expect(result.current.items).toEqual([]);

    const reopened = { ...a, revision: 3 };
    read = Promise.resolve(page([reopened]));
    act(() => result.current.reload());
    await waitFor(() => expect(result.current.items).toEqual([reopened]));
  });

  it("uses the confirmed pin and restore in the warm Home even when refresh is blocked", async () => {
    const a = row("Documents/a.docx");
    const pinned = { ...a, pinnedAt: a.lastOpenedAt, revision: 2 };
    const restored = { ...pinned, revision: 4 };
    const blocked = deferred<ReturnType<typeof page>>();
    let read = Promise.resolve(page([a]));
    const officeHome = {
      list: ({ view }: { view: string }) => view === "pinned" ? Promise.resolve(page([])) : read,
      pin: async () => { read = blocked.promise; return { item: pinned }; },
      remove: async () => ({ removed: true, revision: 3 }),
      restore: async () => ({ item: restored }),
    } as unknown as MatrixOSOfficeHome;
    const first = renderHook(() => useOfficeHome(officeHome, "docs"));
    await waitFor(() => expect(first.result.current.items).toEqual([a]));
    act(() => first.result.current.togglePin(a));
    await waitFor(() => expect(first.result.current.pinned).toEqual([pinned]));
    first.unmount();

    const second = renderHook(() => useOfficeHome(officeHome, "docs"));
    expect(second.result.current.pinned).toEqual([pinned]);
    act(() => second.result.current.remove(pinned));
    await waitFor(() => expect(second.result.current.removed).toEqual(pinned));
    await act(async () => second.result.current.undoRemove());
    second.unmount();

    const third = renderHook(() => useOfficeHome(officeHome, "docs"));
    expect(third.result.current.items).toEqual([restored]);
    expect(third.result.current.pinned).toEqual([restored]);
  });

  it("reconciles an older omitted row and a remove acknowledgement after remount", async () => {
    const a = row("Documents/a.docx");
    const other = row("Documents/other.docx");
    const restored = { ...a, revision: 3 };
    const stale = Promise.withResolvers<ReturnType<typeof page>>();
    const undo = Promise.withResolvers<{ item: OfficeHomeItem }>();
    const remove = vi.fn().mockResolvedValueOnce({ revision: 2 });
    let read = Promise.resolve(page([a]));
    const officeHome = { list: ({ view }: { view: string }) => view === "recent" ? read : Promise.resolve(page([])), remove, restore: () => undo.promise } as unknown as MatrixOSOfficeHome;
    const mount = () => renderHook(() => useOfficeHome(officeHome, "docs"));
    const first = mount();
    await waitFor(() => expect(first.result.current.items).toEqual([a]));
    await act(async () => first.result.current.remove(a));
    act(() => first.result.current.undoRemove());
    first.unmount();
    read = stale.promise;
    const reading = mount();
    read = new Promise(() => undefined);
    await act(async () => undo.resolve({ item: restored }));
    await act(async () => stale.resolve(page([other])));
    reading.unmount();
    const second = mount();
    // The omitted row came from before the restore and is dropped along with that entire reply.
    expect.soft(second.result.current.items).toEqual([restored]);
    read = Promise.resolve(page([restored]));
    await act(async () => second.result.current.reload());
    read = new Promise(() => undefined);
    const held = Promise.withResolvers<{ revision: number }>();
    remove.mockReturnValueOnce(held.promise);
    act(() => second.result.current.remove(restored));
    second.unmount();
    const third = mount();
    await act(async () => held.resolve({ revision: 4 }));
    expect(third.result.current.items).toEqual([]);
  });

  it.each(["pin", "remove", "restore", "pin with a partial page"] as const)("counts a confirmed %s once across list replies", async (kind) => {
    const partial = kind === "pin with a partial page";
    const pinning = kind === "pin" || partial;
    const a = row("Documents/a.docx", { pinnedAt: pinning ? null : "2026-12-01T00:00:00.000Z" });
    const other = row("Documents/other.docx", { pinnedAt: a.lastOpenedAt });
    const saved = { ...a, revision: kind === "restore" ? 3 : 2, pinnedAt: a.lastOpenedAt };
    const ack = Promise.withResolvers<unknown>();
    const after = kind === "remove" ? page([other], 1) : page([saved, other], partial ? 3 : 2);
    let response = Promise.resolve(page([a, other], pinning && !partial ? 1 : 2));
    let straddle = false;
    const list = async ({ view }: { view: string }) => {
      const reply = await response;
      if (partial && view === "pinned") return { ...reply, items: straddle ? [other] : reply.items.filter((item) => item.pinnedAt),
        counts: straddle ? { ...counts, pinned: 2 } : reply.counts, nextCursor: "more" };
      if (view === "pinned" && kind === "remove" && reply === after) return { ...reply, counts: { ...counts, pinned: 2 } };
      return view === "pinned" ? { ...reply, items: reply.items.filter((item) => item.pinnedAt !== null) } : reply;
    };
    const bridge = { list, pin: () => ack.promise, remove: () => kind === "remove" ? ack.promise : Promise.resolve({ revision: 2 }), restore: () => ack.promise } as unknown as MatrixOSOfficeHome;
    const { result } = renderHook(() => useOfficeHome(bridge, "docs"));
    await waitFor(() => expect(result.current.items).toEqual([a, other]));
    if (kind === "restore") { await act(async () => result.current.remove(a)); act(() => result.current.undoRemove()); }
    else act(() => pinning ? result.current.togglePin(a) : result.current.remove(a));
    response = Promise.resolve(after);
    straddle = true;
    await act(async () => result.current.reload());
    straddle = false;
    response = Promise.resolve({ ...after });
    await act(async () => ack.resolve(kind === "remove" ? { revision: 2 } : { item: saved }));
    expect(result.current.counts?.pinned).toBe(after.counts.pinned);
  });
});

describe("Office Home thumbnail scheduling", () => {
  it("requests the thumbnail for a later-page card when it enters the viewport", async () => {
    let update!: IntersectionObserverCallback;
    const observed = vi.fn();
    const observer = { observe: observed, disconnect: vi.fn() } as unknown as IntersectionObserver;
    vi.stubGlobal("IntersectionObserver", class {
      constructor(callback: IntersectionObserverCallback) { update = callback; }
      observe = observer.observe;
      disconnect = observer.disconnect;
    });
    const rows = Array.from({ length: 48 }, (_, index) => row(`Documents/${index}.docx`));
    const thumbnailFor = vi.fn(async () => ({ thumbnail }));
    const officeHome = {
      list: async ({ view, cursor }: { view: string; cursor?: string }) => view === "pinned" ? page([])
        : cursor ? page(rows.slice(24)) : { ...page(rows.slice(0, 24)), nextCursor: "more" },
      thumbnail: thumbnailFor,
    } as unknown as MatrixOSOfficeHome;
    renderHome(officeHome);
    fireEvent.click(await screen.findByRole("button", { name: "Show more" }));
    const card = (await screen.findByRole("button", { name: "Open 45.docx" })).closest("li")!;
    expect(observed).toHaveBeenCalledWith(card);
    expect(thumbnailFor).not.toHaveBeenCalledWith(rows[45]!.path);
    await act(async () => update([{ target: card, isIntersecting: true } as IntersectionObserverEntry], observer));
    expect(thumbnailFor).toHaveBeenCalledWith(rows[45]!.path);
  });

  function pendingThumbnails() {
    const requests: Array<ReturnType<typeof deferred<{ thumbnail: OfficeHomeThumbnail }>>> = [];
    const officeHome = {
      thumbnail: vi.fn(() => {
        const request = deferred<{ thumbnail: OfficeHomeThumbnail }>();
        requests.push(request);
        return request.promise;
      }),
    } as unknown as MatrixOSOfficeHome;
    return { officeHome, requests };
  }

  it("keeps two requests in flight across effect restarts and multiple mounted Homes", async () => {
    const items = Array.from({ length: 8 }, (_, index) => row(`Documents/${index}.docx`));
    const { officeHome, requests } = pendingThumbnails();
    const { rerender } = renderHook((rows) => useThumbnails(officeHome, rows), { initialProps: items.slice(0, 4) });
    expect(requests).toHaveLength(2);
    rerender(items.slice(0, 6));
    renderHook(() => useThumbnails(officeHome, items));
    expect(requests).toHaveLength(2);
    await act(async () => requests[0]!.resolve({ thumbnail }));
    expect(requests).toHaveLength(3);
  });

  it("serves the visible card when superseded batches had filled the queue", async () => {
    const { officeHome, requests } = pendingThumbnails();
    const batch = (n: number) => Array.from({ length: 32 }, (_, i) => row(`Documents/${n}-${i}.docx`));
    const visible = row("Documents/visible.docx");
    const { rerender, result } = renderHook((rows) => useThumbnails(officeHome, rows), { initialProps: batch(0) });
    for (const n of [1, 2, 3]) rerender(batch(n));
    rerender([visible]);
    await act(async () => requests[0]!.resolve({ thumbnail }));
    expect(officeHome.thumbnail).toHaveBeenLastCalledWith(visible.path);
    await act(async () => requests[2]!.resolve({ thumbnail }));
    expect(result.current[visible.id]).toEqual(thumbnail);
  });

  it("repaints both mounted consumers as each of their thumbnails lands", async () => {
    const items = [row("Documents/a.docx"), row("Documents/b.docx")];
    const { officeHome, requests } = pendingThumbnails();
    const first = renderHook(() => useThumbnails(officeHome, items));
    const second = renderHook(() => useThumbnails(officeHome, items));
    expect(requests).toHaveLength(2);
    await act(async () => requests[0]!.resolve({ thumbnail }));
    expect(first.result.current[items[0]!.id]).toEqual(thumbnail);
    expect(second.result.current[items[0]!.id]).toEqual(thumbnail);
    await act(async () => requests[1]!.resolve({ thumbnail }));
    expect(first.result.current[items[1]!.id]).toEqual(thumbnail);
    expect(second.result.current[items[1]!.id]).toEqual(thumbnail);
  });
});

describe("Office Home pin recovery", () => {
  it("offers a row-level Retry even while a different row has a remove Undo", async () => {
    const a = row("Documents/a.docx");
    const b = row("Documents/b.docx");
    vi.spyOn(console, "warn").mockImplementation(() => undefined);
    let rows = [a, b];
    const pin = vi.fn().mockRejectedValueOnce(bridgeError("unavailable")).mockImplementationOnce(async () => {
      const saved = { ...a, pinnedAt: a.lastOpenedAt, revision: 2 };
      rows = [saved];
      return { item: saved };
    });
    const officeHome = {
      list: async ({ view }: { view: string }) => {
        const pinned = rows.filter((item) => item.pinnedAt !== null);
        return page(view === "pinned" ? pinned : rows, pinned.length);
      },
      remove: async () => { rows = [a]; return { removed: true, revision: 2 }; },
      thumbnail: async () => ({ thumbnail }),
      pin,
    } as unknown as MatrixOSOfficeHome;
    renderHome(officeHome);
    fireEvent.click(await screen.findByRole("button", { name: "Remove b.docx from Recent" }));
    await screen.findByRole("button", { name: "Undo" });
    const pinButton = screen.getByRole("button", { name: "Pin a.docx" });
    const card = pinButton.closest("li")!;
    fireEvent.click(pinButton);
    const message = await within(card).findByRole("alert");
    expect(message.textContent).toContain("Couldn't pin");
    fireEvent.click(within(message).getByRole("button", { name: "Retry" }));
    await waitFor(() => expect(pin).toHaveBeenCalledTimes(2));
    expect(pin).toHaveBeenLastCalledWith({ id: a.id, pinned: true, baseRevision: 1 });
    const pinnedButton = await within(card).findByRole("button", { name: "Unpin a.docx" });
    expect(pinnedButton.getAttribute("aria-pressed")).toBe("true");
  });

  it("lets a current lookup failure be retried and ignores a cancelled lookup's failure", async () => {
    const a = row("Documents/a.docx");
    vi.spyOn(console, "warn").mockImplementation(() => undefined);
    const current = deferred<ReturnType<typeof page>>();
    const cancelled = deferred<ReturnType<typeof page>>();
    const list = vi.fn(async ({ view }: { view: string }) => page(view === "pinned" ? [] : [a]));
    const officeHome = {
      list,
      thumbnail: async () => ({ thumbnail }),
      pin: vi.fn().mockRejectedValueOnce(bridgeError("conflict"))
        .mockResolvedValueOnce({ item: { ...a, pinnedAt: a.lastOpenedAt, revision: 3 } }),
    } as unknown as MatrixOSOfficeHome;
    renderHome(officeHome);
    const pinButton = await screen.findByRole("button", { name: "Pin a.docx" });
    const card = pinButton.closest("li")!;
    fireEvent.click(pinButton);
    const keep = await within(card).findByRole("button", { name: "keep mine" });
    list.mockReturnValueOnce(cancelled.promise).mockReturnValueOnce(current.promise);
    fireEvent.click(keep);
    fireEvent.click(keep);
    await act(async () => cancelled.reject(bridgeError("unavailable")));
    expect(screen.queryByText(/Couldn't check the latest pin/)).toBeNull();
    await act(async () => current.reject(bridgeError("unavailable")));
    const message = await within(card).findByRole("alert");
    expect(message.textContent).toContain("Couldn't check the latest pin");
    list.mockResolvedValueOnce(page([{ ...a, revision: 2 }]));
    fireEvent.click(within(message).getByRole("button", { name: "Retry" }));
    await waitFor(() => expect(officeHome.pin).toHaveBeenLastCalledWith({ id: a.id, pinned: true, baseRevision: 2 }));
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

  // Fault (Codex r8 P1 7): two failed probes during a gateway outage dropped a confirmed home back to
  // the legacy start screen, hiding the cached Home and its stale state.
  it("keeps a probe-confirmed home on through a gateway outage of several rechecks", async () => {
    let answer: () => Promise<unknown> = async () => ({ enabled: true });
    const bridge = { officeHome: { enabled: () => answer() } } as never;
    const { result } = renderHook(() => useOfficeHomeFlag(bridge));
    await waitFor(() => expect(result.current).toBe(true));
    answer = async () => { throw bridgeError("unavailable"); };
    for (let attempt = 0; attempt < 3; attempt += 1) {
      act(() => { window.dispatchEvent(new Event("focus")); });
      await new Promise((resolve) => setTimeout(resolve, 2_100));
    }
    expect(result.current).toBe(true);
  }, 15_000);

  // Fault: the gateway's explicit off (flag or kill switch) waited for a second answer.
  it("switches off at once when the gateway answers that the home is off", async () => {
    let answer: () => Promise<unknown> = async () => ({ enabled: true });
    const bridge = { features: { office_v2: true }, officeHome: { enabled: () => answer() } } as never;
    const { result } = renderHook(() => useOfficeHomeFlag(bridge));
    await waitFor(() => expect(result.current).toBe(true));
    answer = async () => ({ enabled: false });
    act(() => { window.dispatchEvent(new Event("focus")); });
    await waitFor(() => expect(result.current).toBe(false));
  });

  // Fault: a cold start on a host without a snapshot showed the new home when the gateway did not answer.
  it("stays on the shipped screen on a cold start whose probe fails", async () => {
    const bridge = { officeHome: { enabled: async () => { throw bridgeError("unavailable"); } } } as never;
    const { result } = renderHook(() => useOfficeHomeFlag(bridge));
    await waitFor(() => expect(result.current).toBe(false));
  });
});
