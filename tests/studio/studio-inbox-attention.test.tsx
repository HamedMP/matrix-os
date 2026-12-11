// @vitest-environment jsdom
// Attention shelves in the Inbox and the row menus (attention-shelves spec; Figma 97.9). With a live attention source the
// Inbox shows Snoozed, Settled today and Archive (paged history), per-row Snooze / Wake / Archive / Unarchive / Unsettle,
// an Undo toast after each change, and the settle footer; the sidebar's "Archive N" opens the Archive tab.
// Faults detected: shelf tabs or the footer shown while attention is not live (promising what does not exist); the
// footer's idle days not following the owner's setting; Settled today not asking for today only; Archive's Show more
// not sending the cursor; an action acting on the wrong item or with no Undo; an undo conflict surfacing server text or
// nothing at all; "Archive N" opening the Inbox on the wrong tab; row menu entries missing, shown signed out, or Wake
// offered on an item that is not snoozed.
import React from "react";
import "@testing-library/jest-dom/vitest";
import { act, cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { attentionItemKey, type AttentionItemRef, type AttentionState } from "@matrix-os/contracts/studio";
import {
  ATTENTION_UNDO_CONFLICT, bindAttentionRowMenu, buildInboxModel, buildRowMenu, inboxSettleFooter, openStudioInbox, sidebarRowMenus, StudioInbox,
  StudioInboxContext, StudioInboxSurface, withAttention, attentionEntries, type InboxAttentionView, type InboxItem, type SidebarSources, type StudioAttention,
} from "@matrix-os/ui/studio";
import { studioHost } from "../../packages/ui/src/studio/registry/studio-host";

beforeAll(() => {
  vi.stubGlobal("requestAnimationFrame", (cb: FrameRequestCallback) => { cb(0); return 0; });
  vi.stubGlobal("ResizeObserver", class { observe() {} unobserve() {} disconnect() {} });
  Element.prototype.scrollIntoView = () => undefined;
  window.HTMLElement.prototype.hasPointerCapture = () => false;
  window.HTMLElement.prototype.releasePointerCapture = () => undefined;
});
afterEach(cleanup);

const NOW = Date.now();
const ago = (minutes: number) => new Date(NOW - minutes * 60_000).toISOString();
const tid = (c: string) => `tws_${c.repeat(32)}:tt_${c.repeat(32)}`;
const tref = (c: string): AttentionItemRef => ({ kind: "terminal", computerId: "computer:main", workspaceId: `tws_${c.repeat(32)}`, tabId: `tt_${c.repeat(32)}` });
const BASE: SidebarSources = {
  computers: [{
    id: "computer:main", label: "Main", kind: "matrix", connection: "connected", projects: [],
    terminals: [
      { id: tid("a"), title: "alpha", status: "needs-you", updatedAt: ago(5) },
      { id: tid("b"), title: "bravo", status: "needs-you", updatedAt: ago(5) },
      { id: tid("c"), title: "charlie", status: "done", updatedAt: ago(30) },
    ],
  }],
  now: NOW,
};
const ENTRIES = attentionEntries(BASE);
const state = (ref: AttentionItemRef, patch: Partial<AttentionState>): AttentionState => ({
  item: ref, snoozedAt: null, snoozedUntil: null, snooze: null, settledAt: null, settleReason: null, archivedAt: null, scopes: [], revision: 1, updatedAt: ago(1), ...patch,
});
const SNOOZED = state(tref("b"), { snoozedAt: ago(1), snoozedUntil: new Date(NOW + 3_600_000).toISOString() });
const SOURCES = withAttention(BASE, ENTRIES, new Map([[attentionItemKey(SNOOZED.item), SNOOZED]]));

function view(patch: Partial<InboxAttentionView> = {}): InboxAttentionView {
  const history = (items: InboxItem[] = [], more = false) => ({ items, hasMore: more, loading: false, failed: false });
  return { idleShelfDays: 7, settled: history(), archive: history(), archivedTotal: 0, onShowMore: vi.fn(), onAction: vi.fn(), ...patch };
}

describe("StudioInbox with live attention", () => {
  it("shows every shelf tab and the footer, with the owner's idle days", () => {
    render(<StudioInbox model={buildInboxModel(SOURCES)} onOpen={vi.fn()} attention={view({ idleShelfDays: 3, archivedTotal: 12 })} />);
    const tabs = screen.getAllByRole("tab").map((tab) => tab.textContent);
    expect(tabs).toEqual(["Needs you1", "Review0", "Snoozed1", "Settled today0", "Archive12"]);
    expect(screen.getByText(inboxSettleFooter(3))).toBeInTheDocument();
    expect(inboxSettleFooter(7)).toBe("Done settles on its own: when you open it, when its PR merges, or after 7 idle days. You can undo it. Archive is separate and reversible.");
  });

  it("has no footer and no Archive tab when attention is not live", () => {
    render(<StudioInbox model={buildInboxModel(SOURCES)} onOpen={vi.fn()} />);
    expect(screen.queryByText(/Done settles on its own/)).toBeNull();
    expect(screen.queryByRole("tab", { name: /Archive/ })).toBeNull();
  });

  it("offers Snooze and Archive on waiting rows, Wake now on snoozed rows; actions name the row's item", async () => {
    const onAction = vi.fn();
    render(<StudioInbox model={buildInboxModel(SOURCES)} onOpen={vi.fn()} attention={view({ onAction })} />);
    const alpha = screen.getByRole("listitem", { name: /alpha/ });
    fireEvent.click(within(alpha).getByRole("button", { name: "Archive" }));
    expect(onAction).toHaveBeenLastCalledWith(expect.objectContaining({ title: "alpha", attentionRef: tref("a") }), { type: "archive" });
    const trigger = within(alpha).getByRole("button", { name: "Snooze" });
    fireEvent.pointerDown(trigger, { button: 0, pointerType: "mouse" });
    fireEvent.click(await screen.findByRole("menuitem", { name: "Until it replies" }));
    expect(onAction).toHaveBeenLastCalledWith(expect.objectContaining({ title: "alpha" }), { type: "snooze", until: "until-reply" });
    const bravo = screen.getByRole("listitem", { name: /bravo/ });
    fireEvent.click(within(bravo).getByRole("button", { name: "Wake now" }));
    expect(onAction).toHaveBeenLastCalledWith(expect.objectContaining({ title: "bravo" }), { type: "wake" });
  });

  it("Settled today rows offer Unsettle; Archive rows offer Unarchive and Show more", () => {
    const onAction = vi.fn();
    const onShowMore = vi.fn();
    const item = buildInboxModel(SOURCES).sections["needs-you"].items[0]!;
    render(<StudioInbox model={buildInboxModel(SOURCES)} onOpen={vi.fn()} attention={view({
      onAction, onShowMore, archivedTotal: 40,
      settled: { items: [{ ...item, key: "s1", title: "settled one" }], hasMore: false, loading: false, failed: false },
      archive: { items: [{ ...item, key: "a1", title: "archived one" }], hasMore: true, loading: false, failed: false },
    })} />);
    fireEvent.mouseDown(screen.getByRole("tab", { name: /Settled today/ }), { button: 0 });
    fireEvent.click(screen.getByRole("tab", { name: /Settled today/ }));
    fireEvent.click(within(screen.getByRole("listitem", { name: /settled one/ })).getByRole("button", { name: "Unsettle" }));
    expect(onAction).toHaveBeenLastCalledWith(expect.objectContaining({ title: "settled one" }), { type: "unsettle" });
    fireEvent.mouseDown(screen.getByRole("tab", { name: /Archive/ }), { button: 0 });
    fireEvent.click(screen.getByRole("tab", { name: /Archive/ }));
    const archived = screen.getByRole("listitem", { name: /archived one/ });
    expect(archived.closest(".ph-no-capture")).not.toBeNull();
    fireEvent.click(within(archived).getByRole("button", { name: "Unarchive" }));
    expect(onAction).toHaveBeenLastCalledWith(expect.objectContaining({ title: "archived one" }), { type: "unarchive" });
    fireEvent.click(screen.getByRole("button", { name: "Show more" }));
    expect(onShowMore).toHaveBeenCalledWith("archive");
  });
});

function fakeAttention(patch: Partial<StudioAttention> = {}): StudioAttention {
  return {
    live: true, sources: SOURCES, counts: { archived: {}, archivedTotal: 3, snoozedTotal: 1 }, version: 1,
    set: vi.fn(async () => ({ ok: true as const, eventId: "00000000-0000-4000-8000-000000000001" })),
    undo: vi.fn(async () => ({ ok: false as const, reason: "conflict" as const })),
    list: vi.fn(async (input) => (input.shelf === "archived"
      ? { states: [state(tref(input.cursor ? "c" : "a"), { archivedAt: ago(2) })], nextCursor: input.cursor ? null : "next_page" }
      : { states: [state(tref("c"), { settledAt: ago(3), settleReason: "visit" })], nextCursor: null })),
    settleDerived: vi.fn(), visitRow: vi.fn(),
    ...patch,
  };
}

const flush = () => act(async () => { await new Promise((resolve) => setTimeout(resolve, 0)); });

describe("StudioInboxSurface with live attention", () => {
  it("reads Settled today since local midnight and pages Archive with its cursor", async () => {
    const attention = fakeAttention();
    render(<StudioInboxContext.Provider value={{ sources: SOURCES, onOpen: vi.fn(), attention, idleShelfDays: 7 }}><StudioInboxSurface /></StudioInboxContext.Provider>);
    await flush();
    const midnight = new Date(new Date(NOW).getFullYear(), new Date(NOW).getMonth(), new Date(NOW).getDate()).toISOString();
    expect(attention.list).toHaveBeenCalledWith({ shelf: "settled", since: midnight, limit: 50 });
    expect(attention.list).toHaveBeenCalledWith({ shelf: "archived", limit: 50 });
    fireEvent.mouseDown(screen.getByRole("tab", { name: /Archive/ }), { button: 0 });
    fireEvent.click(screen.getByRole("tab", { name: /Archive/ }));
    expect(screen.getByRole("listitem", { name: /alpha/ })).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Show more" }));
    await flush();
    expect(attention.list).toHaveBeenCalledWith({ shelf: "archived", limit: 50, cursor: "next_page" });
    expect(screen.getByRole("listitem", { name: /charlie/ })).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Show more" })).toBeNull();
  });

  it("runs an action, then offers Undo; an undo conflict says so in app copy", async () => {
    const attention = fakeAttention();
    const notify = { message: vi.fn(), error: vi.fn() };
    render(<StudioInboxContext.Provider value={{ sources: SOURCES, onOpen: vi.fn(), attention, notify }}><StudioInboxSurface /></StudioInboxContext.Provider>);
    await flush();
    fireEvent.click(within(screen.getByRole("listitem", { name: /alpha/ })).getByRole("button", { name: "Archive" }));
    await flush();
    expect(attention.set).toHaveBeenCalledWith(tref("a"), { type: "archive" });
    expect(notify.message).toHaveBeenCalledWith("Archived", { action: { label: "Undo", onClick: expect.any(Function) } });
    const undo = notify.message.mock.calls[0]![1].action.onClick as () => void;
    undo();
    await flush();
    expect(attention.undo).toHaveBeenCalledWith("00000000-0000-4000-8000-000000000001");
    expect(notify.error).toHaveBeenCalledWith(ATTENTION_UNDO_CONFLICT);
    expect(ATTENTION_UNDO_CONFLICT).toBe("That changed since. Nothing was undone.");
  });

  it("a failed action shows app copy only", async () => {
    const attention = fakeAttention({ set: vi.fn(async () => ({ ok: false as const, reason: "failed" as const })) });
    const notify = { message: vi.fn(), error: vi.fn() };
    render(<StudioInboxContext.Provider value={{ sources: SOURCES, onOpen: vi.fn(), attention, notify }}><StudioInboxSurface /></StudioInboxContext.Provider>);
    await flush();
    fireEvent.click(within(screen.getByRole("listitem", { name: /alpha/ })).getByRole("button", { name: "Archive" }));
    await flush();
    expect(notify.error).toHaveBeenCalledWith("Couldn't archive this. Try again.");
    expect(notify.message).not.toHaveBeenCalled();
  });

  it("\"Archive N\" (openStudioInbox(\"archive\")) opens the Inbox on its Archive tab", async () => {
    const openTab = vi.spyOn(studioHost.host, "openTab").mockImplementation(() => undefined);
    const attention = fakeAttention();
    render(<StudioInboxContext.Provider value={{ sources: SOURCES, onOpen: vi.fn(), attention }}><StudioInboxSurface /></StudioInboxContext.Provider>);
    await flush();
    expect(screen.getByRole("tab", { name: /Needs you/ })).toHaveAttribute("aria-selected", "true");
    act(() => openStudioInbox("archive"));
    await flush();
    expect(openTab).toHaveBeenCalledWith({ kind: "builtin", computerId: "local", path: "__inbox__" }, { title: "Inbox" });
    expect(screen.getByRole("tab", { name: /Archive/ })).toHaveAttribute("aria-selected", "true");
    // A click event passed as the argument (hosts bind it as onClick) is not a tab request.
    act(() => openStudioInbox({} as never));
    expect(screen.getByRole("tab", { name: /Archive/ })).toHaveAttribute("aria-selected", "true");
    openTab.mockRestore();
  });
});

describe("attention row menu entries", () => {
  const ctx = { rowKind: "session" as const, id: tid("a"), computerId: "computer:main" };
  const labels = (sections: ReturnType<typeof buildRowMenu>) => sections.flatMap((section) => section.items.map((item) => item.label));

  it("offers nothing until a live source is bound", () => {
    expect(labels(buildRowMenu(ctx, sidebarRowMenus.list(), () => true))).not.toContain("Snooze");
  });

  it("Snooze ▸ presets and Archive on an awake row; Wake on a snoozed one; Unarchive on an archived one", async () => {
    let placed = { snoozed: false, archived: false };
    const set = vi.fn(async () => ({ ok: true as const, eventId: "00000000-0000-4000-8000-000000000002" }));
    const notify = { message: vi.fn(), error: vi.fn() };
    const unbind = bindAttentionRowMenu({ resolve: (c) => (c.id === tid("a") ? { ref: tref("a"), ...placed } : null), set, undo: vi.fn(), notify });
    const entries = () => sidebarRowMenus.list();
    expect(labels(buildRowMenu(ctx, entries(), () => true))).toEqual(expect.arrayContaining(["Snooze", "Archive"]));
    expect(labels(buildRowMenu(ctx, entries(), () => true))).not.toContain("Wake");
    const snooze = entries().find((item) => item.id === "attention.snooze")!;
    const presets = snooze.children!(ctx);
    expect(presets.map((preset) => preset.label)).toEqual(expect.arrayContaining(["1 hour", "Tomorrow 9:00", "Next week", "Until it replies"]));
    presets.find((preset) => preset.label === "Until it replies")!.run(ctx);
    await flush();
    expect(set).toHaveBeenCalledWith(tref("a"), { type: "snooze", until: "until-reply" });
    expect(notify.message).toHaveBeenCalledWith("Snoozed until it replies", expect.objectContaining({ action: expect.objectContaining({ label: "Undo" }) }));
    placed = { snoozed: true, archived: false };
    expect(labels(buildRowMenu(ctx, entries(), () => true))).toEqual(expect.arrayContaining(["Wake", "Archive"]));
    expect(labels(buildRowMenu(ctx, entries(), () => true))).not.toContain("Snooze");
    placed = { snoozed: false, archived: true };
    expect(labels(buildRowMenu(ctx, entries(), () => true))).toContain("Unarchive");
    expect(labels(buildRowMenu({ rowKind: "chat", id: "other" }, entries(), () => true))).not.toContain("Archive");
    unbind();
    expect(labels(buildRowMenu(ctx, entries(), () => true))).not.toContain("Unarchive");
  });
});
