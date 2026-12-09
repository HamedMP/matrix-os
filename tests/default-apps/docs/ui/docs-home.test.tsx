// @vitest-environment jsdom
/**
 * The Docs home on the Studio v2 design (spec 2788 HOME-1, HOME-2, Figma H.1)
 * behind `studio_v2 && studio_v2_office`: the flag picks the home or the
 * shipped start screen, a flag switch keeps the open document, unknown counts
 * show no number, the old recents slot is imported once, and pins are
 * optimistic with a visible conflict. Renderer tests: the bridge is faked.
 */
import { act, cleanup, fireEvent, screen, waitFor, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { OfficeHomeCounts, OfficeHomeItem } from "../../../../home/apps/_shared/matrix-os";
import { clearOfficeHomeMemory } from "../../../../home/apps/_shared/office-ui/home/office-home-client";
import { DocumentSession } from "../../../../home/apps/docs/src/session/document-session";
import { OfficeHomeTouchRequestSchema } from "../../../../packages/contracts/src/office-home";
import { docxFromParagraphs, findSurface, installBridge, renderApp, typeInto } from "./harness";

afterEach(() => { cleanup(); clearOfficeHomeMemory(); vi.restoreAllMocks(); });

interface FakeOfficeHome {
  rows: OfficeHomeItem[];
  counts: Partial<OfficeHomeCounts>;
  imports: Array<Array<{ path: string; openedAt: string }>>;
  touches: string[];
  /** When set, the next pin answers `conflict`. */
  conflictNext: boolean;
  removedRows: OfficeHomeItem[];
}

let uuid = 0;
function row(path: string, overrides: Partial<OfficeHomeItem> = {}): OfficeHomeItem {
  uuid++;
  return {
    id: `00000000-0000-4000-8000-${String(uuid).padStart(12, "0")}`, app: "docs", path, name: path.split("/").pop() as string,
    source: "matrix_home", sourceLabel: "Matrix home", lastOpenedAt: new Date(Date.now() - uuid * 60_000).toISOString(),
    lastEditedAt: null, lastEditedBy: null, pinnedAt: null, anchor: null, revisionCount: null, trackChanges: null, state: "ok", revision: 1,
    ...overrides,
  };
}

function bridgeError(code: string): Error {
  return Object.assign(new Error(code), { name: "OfficeHomeBridgeError", code });
}

function installOfficeHome(flag: boolean | null | "absent", fake: Partial<FakeOfficeHome> = {}, files: Record<string, Uint8Array> = {}, pending?: string) {
  const bridge = installBridge(files, pending === undefined ? {} : { pending });
  const state: FakeOfficeHome = { rows: [], counts: {}, imports: [], touches: [], conflictNext: false, removedRows: [], ...fake };
  const kv = new Map<string, string>();
  const featureListeners = new Set<() => void>();
  const features: { office_v2?: boolean | null } = {};
  if (flag !== "absent") features.office_v2 = flag;
  const officeHome = {
    async enabled() { return { enabled: true }; },
    async list({ view }: { view: string }) {
      const items = view === "pinned" ? state.rows.filter((r) => r.pinnedAt) : state.rows;
      const pinned = state.rows.filter((r) => r.pinnedAt).length;
      // Bridge replies are serialized snapshots; later writes cannot mutate a list already returned.
      return { items: items.map((item) => ({ ...item })), nextCursor: null, counts: { pinned, shared: null, org: null, trash: null, ...state.counts }, asOf: new Date().toISOString() };
    },
    async touch({ path }: { path: string }) {
      state.touches.push(path);
      return { item: row(path) };
    },
    async pin({ id, pinned, baseRevision }: { id: string; pinned: boolean; baseRevision: number }) {
      const target = state.rows.find((r) => r.id === id);
      if (!target) throw bridgeError("not_found");
      if (state.conflictNext || target.revision !== baseRevision) { state.conflictNext = false; throw bridgeError("conflict"); }
      Object.assign(target, { pinnedAt: pinned ? new Date().toISOString() : null, revision: target.revision + 1 });
      return { item: { ...target } };
    },
    async remove({ id }: { id: string }) {
      const target = state.rows.find((r) => r.id === id);
      if (!target) throw bridgeError("not_found");
      // Like the repository: remove and restore each bump the revision.
      state.rows = state.rows.filter((r) => r !== target);
      target.revision += 1;
      state.removedRows.push(target);
      return { removed: true, revision: target.revision };
    },
    async restore({ id }: { id: string }) {
      const target = state.removedRows.find((r) => r.id === id);
      if (!target) throw bridgeError("not_found");
      target.revision += 1;
      state.rows.push(target);
      state.removedRows = state.removedRows.filter((r) => r !== target);
      return { item: target };
    },
    async import(entries: Array<{ path: string; openedAt: string }>) {
      state.imports.push(entries);
      for (const entry of entries) if (!state.rows.some((r) => r.path === entry.path)) state.rows.push(row(entry.path));
      return { imported: entries.length };
    },
  };
  Object.assign((window as unknown as { MatrixOS: object }).MatrixOS, {
    officeHome,
    ...(flag === "absent" ? {} : { features, onFeaturesChange: (listener: () => void) => { featureListeners.add(listener); return () => featureListeners.delete(listener); } }),
    readData: async (key: string) => kv.get(key) ?? null,
    writeData: async (key: string, value: string) => { kv.set(key, value); },
  });
  const setFlag = (value: boolean | null) => {
    features.office_v2 = value;
    act(() => { for (const listener of featureListeners) listener(); });
  };
  return { bridge, officeHome, state, kv, setFlag };
}

describe("Docs home flag (HOME-1)", () => {
  // Fault: an undecided flag blocks or shows the new home.
  it("renders the shipped start screen while the flag is undecided", async () => {
    installOfficeHome(null, { rows: [row("Documents/a.docx")] });
    renderApp();
    expect(await screen.findByRole("heading", { name: "Recent documents" })).toBeTruthy();
    expect(screen.queryByRole("navigation", { name: "Docs home" })).toBeNull();
  });

  // Fault: flag off still shows the new home.
  it("renders the shipped start screen with the flag off", async () => {
    installOfficeHome(false, { rows: [row("Documents/a.docx")] });
    renderApp();
    expect(await screen.findByRole("heading", { name: "Recent documents" })).toBeTruthy();
  });

  // Fault (Codex P1): a live kill (MATRIX_OFFICE_HOME=0, gateway answers that the home is off) leaves
  // the new home on because the client trusts its positive feature snapshot.
  it("goes back to the shipped start screen when the gateway has switched the home off", async () => {
    installOfficeHome(true, { rows: [row("Documents/a.docx")] });
    const officeHome = (window as unknown as { MatrixOS: { officeHome: { enabled: () => Promise<unknown> } } }).MatrixOS.officeHome;
    officeHome.enabled = async () => ({ enabled: false });
    renderApp();
    expect(await screen.findByRole("heading", { name: "Recent documents" }, { timeout: 5000 })).toBeTruthy();
    expect(screen.queryByRole("navigation", { name: "Docs home" })).toBeNull();
  });

  // Fault (Codex P1): an app that was already open never rechecked, so a later kill left its home on.
  it("rechecks the gateway when the window comes back, and turns the home off after a kill", async () => {
    installOfficeHome(true, { rows: [row("Documents/a.docx")] });
    renderApp();
    expect(await screen.findByRole("navigation", { name: "Docs home" })).toBeTruthy();
    const officeHome = (window as unknown as { MatrixOS: { officeHome: { enabled: () => Promise<unknown> } } }).MatrixOS.officeHome;
    officeHome.enabled = async () => ({ enabled: false });
    act(() => { window.dispatchEvent(new Event("focus")); });
    expect(await screen.findByRole("heading", { name: "Recent documents" }, { timeout: 5000 })).toBeTruthy();
  });

  // Fault: flag on keeps showing the shipped start screen.
  it("renders the H.1 home with the flag on", async () => {
    installOfficeHome(true, { rows: [row("Documents/contract.docx")] });
    renderApp();
    expect(await screen.findByRole("navigation", { name: "Docs home" })).toBeTruthy();
    expect(await screen.findByText("Continue where you left off")).toBeTruthy();
    expect(screen.getByRole("button", { name: "Resume" })).toBeTruthy();
    expect(screen.queryByRole("heading", { name: "Recent documents" })).toBeNull();
  });

  // Fault: without the WS-2 snapshot the home never turns on, even when the gateway serves it (swarm-stub probe).
  it("turns on when the host has no flag snapshot but the office home answers", async () => {
    installOfficeHome("absent", { rows: [row("Documents/contract.docx")] });
    renderApp();
    expect(await screen.findByRole("navigation", { name: "Docs home" })).toBeTruthy();
  });

  // Fault: switching the flag at runtime loses the open document or needs a reload.
  it("swaps the home at runtime without losing the open document", async () => {
    const { setFlag } = installOfficeHome(false, { rows: [] }, { "Documents/plan.docx": await docxFromParagraphs(["Kick-off notes"]) }, "Documents/plan.docx");
    renderApp();
    const surface = await findSurface();
    setFlag(true);
    expect(await findSurface()).toBe(surface);
    expect(surface.textContent).toContain("Kick-off notes");
    fireEvent.click(screen.getByRole("button", { name: "Back to Docs home" }));
    expect(await screen.findByRole("navigation", { name: "Docs home" })).toBeTruthy();
  });
});

describe("Docs home content (HOME-2)", () => {
  // Fault: an unknown count renders as 0, or Shared/Org show while their source is missing.
  it("shows server counts and hides entries whose count is unknown", async () => {
    installOfficeHome(true, { rows: [row("Documents/a.docx", { pinnedAt: new Date().toISOString() })] });
    renderApp();
    const nav = await screen.findByRole("navigation", { name: "Docs home" });
    await waitFor(() => expect(within(nav).getByRole("button", { name: /Pinned/ }).textContent).toContain("1"));
    expect(within(nav).queryByRole("button", { name: /Shared with me/ })).toBeNull();
    expect(within(nav).queryByRole("button", { name: /Org/ })).toBeNull();
    expect(within(nav).queryByRole("button", { name: /Trash/ })).toBeNull();
  });

  // Fault: an empty Recent list is shown as success instead of its own state.
  it("shows the empty state, not an empty success, when nothing was opened", async () => {
    installOfficeHome(true, { rows: [] });
    renderApp();
    expect(await screen.findByRole("heading", { name: "No documents yet" })).toBeTruthy();
  });

  // Fault (Codex P1/P2): a first-run home hides This computer and offers only a canned rabbit prompt.
  // Codex r10 P2: Figma H.5 puts "or ask a rabbit to start one" on the card, which opens the editable box.
  it("keeps the sources and opens the editable Ask a rabbit box from the empty card", async () => {
    installOfficeHome(true, { rows: [] });
    Object.assign((window as unknown as { MatrixOS: Record<string, unknown> }).MatrixOS, { capabilities: async () => ({ ai: true }) });
    renderApp();
    await screen.findByRole("heading", { name: "No documents yet" });
    expect(within(screen.getByRole("group", { name: "Sources" })).getByRole("button", { name: /This computer/ })).toBeTruthy();
    expect(screen.queryByRole("region", { name: "Ask a rabbit" })).toBeNull();
    fireEvent.click(await screen.findByRole("button", { name: "or ask a rabbit to start one" }));
    const input = within(screen.getByRole("region", { name: "Ask a rabbit" })).getByRole("textbox");
    expect(document.activeElement).toBe(input);
  });

  it("hides the empty card's rabbit when AI is not allowed", async () => {
    installOfficeHome(true, { rows: [] });
    Object.assign((window as unknown as { MatrixOS: Record<string, unknown> }).MatrixOS, { capabilities: async () => ({ ai: false }) });
    renderApp();
    await screen.findByRole("heading", { name: "No documents yet" });
    await waitFor(() => expect(screen.queryByRole("button", { name: "or ask a rabbit to start one" })).toBeNull());
  });

  // Fault: the slot import runs on every load, or the mark is written before the import succeeds.
  it("imports the old recents slot once", async () => {
    const { bridge, state, kv } = installOfficeHome(true, { rows: [] });
    await bridge.db.bulkInsert("recent_documents", [{ slot: "recent", payload: { entries: [{ path: "Documents/old.docx", name: "old.docx", openedAt: "2026-11-01T09:00:00.000Z" }] } }]);
    const first = renderApp();
    await waitFor(() => expect(state.imports).toHaveLength(1));
    expect(state.imports[0]).toEqual([{ path: "Documents/old.docx", openedAt: "2026-11-01T09:00:00.000Z" }]);
    await waitFor(() => expect(kv.has("office_home_migrated")).toBe(true));
    expect((await screen.findAllByText("old.docx")).length).toBeGreaterThan(0);
    first.unmount();
    renderApp();
    await screen.findByRole("navigation", { name: "Docs home" });
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(state.imports).toHaveLength(1);
  });

  // Fault: a pin conflict silently reverts the owner's choice.
  it("keeps the owner's pin visible on a conflict and offers keep mine / use theirs", async () => {
    const { state } = installOfficeHome(true, { rows: [row("Documents/a.docx")], conflictNext: true });
    renderApp();
    fireEvent.click(await screen.findByRole("button", { name: "Pin a.docx" }));
    expect(await screen.findByText(/Changed elsewhere/)).toBeTruthy();
    expect(screen.getByRole("button", { name: "Unpin a.docx" })).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "keep mine" }));
    await waitFor(() => expect(state.rows[0]?.pinnedAt).not.toBeNull());
    await waitFor(() => expect(screen.queryByText(/Changed elsewhere/)).toBeNull());
  });

  // Fault (Codex P1): keep mine, then use theirs while keep mine is still looking the row up:
  // the stale keep mine still sends the owner's earlier choice.
  it("lets use theirs cancel a keep mine that is still looking up the row", async () => {
    const { state } = installOfficeHome(true, { rows: [row("Documents/a.docx")], conflictNext: true });
    const officeHome = (window as unknown as { MatrixOS: { officeHome: { list: (input: unknown) => Promise<unknown>; pin: (input: unknown) => Promise<unknown> } } }).MatrixOS.officeHome;
    renderApp();
    fireEvent.click(await screen.findByRole("button", { name: "Pin a.docx" }));
    expect(await screen.findByText(/Changed elsewhere/)).toBeTruthy();
    const originalList = officeHome.list;
    const releases: Array<() => void> = [];
    officeHome.list = async (input) => { await new Promise<void>((resolve) => { releases.push(resolve); }); return originalList(input); };
    const pins: unknown[] = [];
    const originalPin = officeHome.pin;
    officeHome.pin = async (input) => { pins.push(input); return originalPin(input); };
    fireEvent.click(screen.getByRole("button", { name: "keep mine" }));
    fireEvent.click(screen.getByRole("button", { name: "use theirs" }));
    officeHome.list = originalList;
    // Let every waiting lookup through, including keep mine's.
    for (let round = 0; round < 5; round++) { for (const release of releases.splice(0)) release(); await new Promise((resolve) => setTimeout(resolve, 30)); }
    expect(pins).toHaveLength(0);
    expect(state.rows[0]?.pinnedAt).toBeNull();
  });

  // Fault: keep mine cannot find a row reached through Show more and drops the choice.
  it("keeps mine on a row beyond the first page", async () => {
    const { state } = installOfficeHome(true, { rows: Array.from({ length: 52 }, (_, i) => row(`Documents/q-${i}.docx`)) });
    const officeHome = (window as unknown as { MatrixOS: { officeHome: { list: (input: { view: string; cursor?: string; limit?: number }) => Promise<unknown> } } }).MatrixOS.officeHome;
    officeHome.list = async ({ view, cursor, limit = 24 }) => {
      const pinned = state.rows.filter((r) => r.pinnedAt);
      const rows = view === "pinned" ? pinned : state.rows;
      const start = cursor ? Number(cursor) : 0;
      return { items: rows.slice(start, start + limit).map((item) => ({ ...item })), nextCursor: start + limit < rows.length ? String(start + limit) : null,
        counts: { pinned: pinned.length, shared: null, org: null, trash: null }, asOf: new Date().toISOString() };
    };
    renderApp();
    await screen.findByRole("button", { name: "Open q-0.docx" });
    fireEvent.click(screen.getByRole("button", { name: "Show more" }));
    await screen.findByRole("button", { name: "Open q-30.docx" });
    fireEvent.click(screen.getByRole("button", { name: "Show more" }));
    state.conflictNext = true;
    fireEvent.click(await screen.findByRole("button", { name: "Pin q-51.docx" }));
    expect(await screen.findByText(/Changed elsewhere/)).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "keep mine" }));
    await waitFor(() => expect(state.rows[51]?.pinnedAt).not.toBeNull());
  });

  // Fault: a pin past the 400-pin cap silently drops the owner's choice (gateway answers `limit`).
  it("says how many files can be pinned when the pin limit is reached", async () => {
    installOfficeHome(true, { rows: [row("Documents/a.docx")] });
    const officeHome = (window as unknown as { MatrixOS: { officeHome: { pin: () => Promise<unknown> } } }).MatrixOS.officeHome;
    officeHome.pin = async () => { throw bridgeError("limit"); };
    vi.spyOn(console, "warn").mockImplementation(() => undefined);
    renderApp();
    fireEvent.click(await screen.findByRole("button", { name: "Pin a.docx" }));
    expect(await screen.findByText("You can pin up to 400 files. Unpin one first.")).toBeTruthy();
    expect(screen.getByRole("button", { name: "Pin a.docx" })).toBeTruthy();
  });

  // Fault: removing a pinned file leaves its pin in the Pinned count.
  it("drops a removed pinned file from the Pinned count", async () => {
    installOfficeHome(true, { rows: [{ ...row("Documents/a.docx"), pinnedAt: "2026-12-01T00:00:00.000Z" }, row("Documents/b.docx")] });
    renderApp();
    expect((await screen.findByRole("button", { name: /^Pinned/ })).textContent).toContain("1");
    fireEvent.click((await screen.findAllByRole("button", { name: "Remove a.docx from Recent" }))[0]!);
    await waitFor(() => expect(screen.getByRole("button", { name: /^Pinned/ }).textContent).toContain("0"));
  });

  // Fault: removing from Recent has no undo, or Undo does not bring the file back.
  it("removes from Recent at once and offers Undo", async () => {
    const { state } = installOfficeHome(true, { rows: [row("Documents/a.docx"), row("Documents/b.docx")] });
    renderApp();
    fireEvent.click(await screen.findByRole("button", { name: "Remove a.docx from Recent" }));
    expect(screen.queryByRole("button", { name: "Open a.docx" })).toBeNull();
    expect(await screen.findByText("Removed a.docx from Recent")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Undo" }));
    // Undo is a restore plus a list reload: two bridge round trips.
    expect(await screen.findByRole("button", { name: "Open a.docx" }, { timeout: 5000 })).toBeTruthy();
    expect(state.rows.map((r) => r.path)).toContain("Documents/a.docx");
  });

  // Fault: an undo that lost a race silently does nothing, or says something generic.
  it("says Couldn't undo · Changed elsewhere when the undo conflicts", async () => {
    installOfficeHome(true, { rows: [row("Documents/a.docx")] });
    const officeHome = (window as unknown as { MatrixOS: { officeHome: { restore: () => Promise<unknown> } } }).MatrixOS.officeHome;
    officeHome.restore = async () => { throw bridgeError("conflict"); };
    vi.spyOn(console, "warn").mockImplementation(() => undefined);
    renderApp();
    fireEvent.click(await screen.findByRole("button", { name: "Remove a.docx from Recent" }));
    fireEvent.click(await screen.findByRole("button", { name: "Undo" }));
    expect(await screen.findByText("Couldn't undo · Changed elsewhere")).toBeTruthy();
  });

  // Fault: only the first page of Recent is ever reachable.
  it("loads the next page of Recent with Show more", async () => {
    const { state } = installOfficeHome(true, { rows: Array.from({ length: 30 }, (_, i) => row(`Documents/p-${i}.docx`)) });
    const officeHome = (window as unknown as { MatrixOS: { officeHome: { list: (input: { view: string; cursor?: string }) => Promise<unknown> } } }).MatrixOS.officeHome;
    officeHome.list = async ({ view, cursor }) => {
      const rows = view === "pinned" ? [] : state.rows;
      const start = cursor ? Number(cursor) : 0;
      const items = rows.slice(start, start + 24);
      return { items, nextCursor: start + 24 < rows.length ? String(start + 24) : null, counts: { pinned: 0, shared: null, org: null, trash: null }, asOf: new Date().toISOString() };
    };
    renderApp();
    await screen.findByRole("button", { name: "Open p-0.docx" });
    expect(screen.queryByRole("button", { name: "Open p-29.docx" })).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Show more" }));
    expect(await screen.findByRole("button", { name: "Open p-29.docx" })).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Show more" })).toBeNull();
  });

  // Fault: a second click while the first pin is in flight races it and is lost.
  it("waits for a pin answer before taking another click on that card", async () => {
    const { state } = installOfficeHome(true, { rows: [row("Documents/a.docx")] });
    const officeHome = (window as unknown as { MatrixOS: { officeHome: { pin: (input: unknown) => Promise<unknown> } } }).MatrixOS.officeHome;
    let release!: () => void;
    const original = officeHome.pin;
    const calls: unknown[] = [];
    officeHome.pin = async (input) => { calls.push(input); await new Promise<void>((resolve) => { release = resolve; }); return original(input); };
    renderApp();
    fireEvent.click(await screen.findByRole("button", { name: "Pin a.docx" }));
    const unpin = await screen.findByRole("button", { name: "Unpin a.docx" });
    expect(unpin.hasAttribute("disabled")).toBe(true);
    fireEvent.click(unpin);
    expect(calls).toHaveLength(1);
    release();
    await waitFor(() => expect(state.rows[0]?.pinnedAt).not.toBeNull());
  });

  // Fault: opening a document does not reach the office home (no dual-write).
  it("records an opened document in the office home as well as the slot", async () => {
    const { state } = installOfficeHome(false, { rows: [] }, { "Documents/plan.docx": await docxFromParagraphs(["x"]) }, "Documents/plan.docx");
    renderApp();
    await findSurface();
    await waitFor(() => expect(state.touches).toContain("Documents/plan.docx"));
  });
});

describe("Docs Home edit attribution", () => {
  // Fault: the owner's delayed write reply could take credit for an Assistant edit that committed later.
  it.each(["in-place save", "Save As"] as const)("reports the committed file time after a delayed %s reply", async (mode) => {
    const sourcePath = "Documents/plan.docx";
    const saveAs = mode === "Save As";
    const targetPath = saveAs ? "Documents/new-plan.docx" : sourcePath;
    const ownerWrittenAt = "2026-11-23T10:00:00.000Z";
    const assistantBytes = await docxFromParagraphs(["A later Assistant edit"]);
    const { bridge, officeHome } = installOfficeHome(false, {}, { [sourcePath]: await docxFromParagraphs(["Plan"]) }, saveAs ? undefined : sourcePath);
    const touches = vi.spyOn(officeHome, "touch").mockImplementation(async (request) => {
      OfficeHomeTouchRequestSchema.parse({ ...request, app: "docs" });
      return { item: row(request.path) };
    });
    const originalWrite = bridge.files.write;
    const reply = Promise.withResolvers<void>();
    bridge.files.write = async (...args) => {
      const written = await originalWrite(...args);
      await reply.promise;
      return { ...written, modifiedAt: ownerWrittenAt };
    };

    renderApp();
    if (saveAs) fireEvent.click(await screen.findByRole("button", { name: /^Blank document/ }));
    const surface = await findSurface();
    act(() => typeInto(surface, "Owner edit"));
    fireEvent.click(screen.getByRole("button", { name: "Save" }));
    if (saveAs) {
      const dialog = await screen.findByRole("dialog", { name: "Save document" });
      fireEvent.change(within(dialog).getByLabelText("Folder"), { target: { value: "Documents" } });
      fireEvent.change(within(dialog).getByLabelText("File name"), { target: { value: "new-plan" } });
      fireEvent.click(within(dialog).getByRole("button", { name: "Save" }));
    }

    await waitFor(() => expect(bridge.files.writes).toContainEqual(expect.objectContaining({ path: targetPath })));
    bridge.files.put(targetPath, assistantBytes);
    await act(async () => reply.resolve());
    await waitFor(() => expect(touches).toHaveBeenCalledWith(expect.objectContaining(
      saveAs
        ? { path: targetPath, intent: "open", edited: true, editedAt: ownerWrittenAt }
        : { path: targetPath, intent: "save", editedAt: ownerWrittenAt },
    )));
    expect(bridge.files.bytes(targetPath)).toEqual(assistantBytes);
  });
});

describe("Docs Continue (HOME-3)", () => {
  function caretBlockText(): string | null {
    const node = document.getSelection()?.focusNode ?? null;
    const element = node instanceof Element ? node : node?.parentElement ?? null;
    return element?.closest("[data-block-id]")?.textContent ?? null;
  }

  // Fault: Resume opens the file at the top instead of where the owner left off.
  it("Resume opens the document at its paragraph anchor", async () => {
    const bytes = await docxFromParagraphs(["First", "Second", "Third paragraph here", "Fourth"]);
    installOfficeHome(true, { rows: [row("Documents/plan.docx", { anchor: { kind: "paragraph", index: 2, label: "Paragraph 3" } })] }, { "Documents/plan.docx": bytes });
    renderApp();
    expect(await screen.findByText(/Paragraph 3/)).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Resume" }));
    await findSurface();
    await waitFor(() => expect(caretBlockText()).toBe("Third paragraph here"));
  });

  // Fault: "Open the Assistant" opens the file without the Assistant panel.
  it("Open the Assistant opens the document with the Assistant panel", async () => {
    installOfficeHome(true, { rows: [row("Documents/plan.docx")] }, { "Documents/plan.docx": await docxFromParagraphs(["x"]) });
    renderApp();
    fireEvent.click(await screen.findByRole("button", { name: "Open the Assistant" }));
    await findSurface();
    expect(await screen.findByRole("group", { name: "Assistant mode" }, { timeout: 5000 })).toBeTruthy();
  });

  // Fault: leaving a document does not record where the owner was.
  it("records the paragraph the caret was in when the owner goes back home", async () => {
    const bytes = await docxFromParagraphs(["Intro", "Body text"]);
    const touched: unknown[] = [];
    const { state } = installOfficeHome(true, { rows: [row("Documents/plan.docx", { anchor: { kind: "paragraph", index: 1, label: "Paragraph 2" } })] }, { "Documents/plan.docx": bytes });
    const officeHome = (window as unknown as { MatrixOS: { officeHome: { touch: (input: unknown) => Promise<unknown> } } }).MatrixOS.officeHome;
    const original = officeHome.touch;
    officeHome.touch = async (input) => { touched.push(input); return original(input); };
    renderApp();
    fireEvent.click(await screen.findByRole("button", { name: "Resume" }));
    await findSurface();
    await waitFor(() => expect(caretBlockText()).toBe("Body text"));
    fireEvent.click(screen.getByRole("button", { name: "Back to Docs home" }));
    // An anchor-only touch: it must not reorder Recent (Codex P1, intent "anchor").
    await waitFor(() => expect(touched).toContainEqual(expect.objectContaining({ path: "Documents/plan.docx", intent: "anchor", anchor: expect.objectContaining({ kind: "paragraph", index: 1 }) })));
    expect(state).toBeTruthy();
  });

  // Fault (Codex P1): the caret was remembered 400 ms after it moved, so opening another file
  // right after moving lost the latest position.
  it("records the latest paragraph when another file opens right after the caret moved", async () => {
    const bytes = await docxFromParagraphs(["Intro", "Body text"]);
    const other = await docxFromParagraphs(["Other"]);
    const touched: unknown[] = [];
    const { bridge } = installOfficeHome(true, { rows: [row("Documents/plan.docx", { anchor: { kind: "paragraph", index: 1, label: "Paragraph 2" } })] }, { "Documents/plan.docx": bytes, "Documents/other.docx": other });
    const officeHome = (window as unknown as { MatrixOS: { officeHome: { touch: (input: unknown) => Promise<unknown> } } }).MatrixOS.officeHome;
    const original = officeHome.touch;
    officeHome.touch = async (input) => { touched.push(input); return original(input); };
    renderApp();
    fireEvent.click(await screen.findByRole("button", { name: "Resume" }));
    await findSurface();
    await waitFor(() => expect(caretBlockText()).toBe("Body text"));
    act(() => { bridge.sendOpenRequest("Documents/other.docx"); });
    await waitFor(() => expect(touched).toContainEqual(expect.objectContaining({ path: "Documents/plan.docx", intent: "anchor", anchor: expect.objectContaining({ kind: "paragraph", index: 1 }) })));
  });

  // Fault: closing the app window (or opening another file) never records where the owner was.
  it("records the paragraph when the window is hidden", async () => {
    const bytes = await docxFromParagraphs(["Intro", "Body text"]);
    const touched: unknown[] = [];
    installOfficeHome(true, { rows: [row("Documents/plan.docx", { anchor: { kind: "paragraph", index: 1, label: "Paragraph 2" } })] }, { "Documents/plan.docx": bytes });
    const officeHome = (window as unknown as { MatrixOS: { officeHome: { touch: (input: unknown) => Promise<unknown> } } }).MatrixOS.officeHome;
    const original = officeHome.touch;
    officeHome.touch = async (input) => { touched.push(input); return original(input); };
    renderApp();
    fireEvent.click(await screen.findByRole("button", { name: "Resume" }));
    await findSurface();
    await waitFor(() => expect(caretBlockText()).toBe("Body text"));
    window.dispatchEvent(new Event("pagehide"));
    await waitFor(() => expect(touched).toContainEqual(expect.objectContaining({ path: "Documents/plan.docx", intent: "anchor", anchor: expect.objectContaining({ kind: "paragraph", index: 1 }) })));
  });
});

describe("Ask a rabbit (HOME-7)", () => {
  // Fault: the rabbit's draft is saved without a click, or the prompt never reaches the Assistant.
  it("drafts into a new unsaved document through the Assistant and saves nothing", async () => {
    const { bridge } = installOfficeHome(true, { rows: [row("Documents/a.docx")] });
    const prompts: string[] = [];
    Object.assign((window as unknown as { MatrixOS: Record<string, unknown> }).MatrixOS, {
      capabilities: async () => ({ ai: true }),
      ai: { routes: async () => ({ routes: [], defaultRoute: null }), generate: async ({ prompt }: { prompt: string }) => { prompts.push(prompt); return { text: "{\"kind\":\"docx\",\"edits\":[]}" }; } },
    });
    renderApp();
    const box = await screen.findByRole("region", { name: "Ask a rabbit" });
    fireEvent.change(within(box).getByRole("textbox"), { target: { value: "Draft a kickoff memo" } });
    fireEvent.click(within(box).getByRole("button", { name: /Draft it/ }));
    await findSurface();
    await waitFor(() => expect(prompts.some((prompt) => prompt.includes("Draft a kickoff memo"))).toBe(true));
    expect(await screen.findByRole("group", { name: "Assistant mode" }, { timeout: 5000 })).toBeTruthy();
    expect(bridge.files.writes).toHaveLength(0);
  });

  // Fault (Codex r10 P1 9): "Redline the Acme MSA" opened a blank document and sent only the prompt.
  it("drafts on an unsaved copy of the Home file the request names, with track changes on", async () => {
    const bytes = await docxFromParagraphs(["Acme master services terms"]);
    const { bridge } = installOfficeHome(true, { rows: [row("Documents/a.docx"), row("Documents/Acme MSA.docx")] }, { "Documents/Acme MSA.docx": bytes });
    const prompts: string[] = [];
    Object.assign((window as unknown as { MatrixOS: Record<string, unknown> }).MatrixOS, {
      capabilities: async () => ({ ai: true }),
      ai: { routes: async () => ({ routes: [], defaultRoute: null }), generate: async ({ prompt }: { prompt: string }) => { prompts.push(prompt); return { text: "{\"kind\":\"docx\",\"edits\":[]}" }; } },
    });
    renderApp();
    const box = await screen.findByRole("region", { name: "Ask a rabbit" });
    fireEvent.change(within(box).getByRole("textbox"), { target: { value: "Redline the Acme MSA" } });
    fireEvent.click(within(box).getByRole("button", { name: /Draft it/ }));
    await findSurface();
    await waitFor(() => expect(prompts.some((prompt) => prompt.includes("Redline the Acme MSA") && prompt.includes("Acme master services terms"))).toBe(true));
    expect((await screen.findAllByText(/Copy of Acme MSA/)).length).toBeGreaterThan(0);
    expect(screen.getByText("Track changes on")).toBeTruthy();
    expect(bridge.files.writes).toHaveLength(0);
  });

  it("picks the named Home file or template for a rabbit request", async () => {
    const { rabbitSource } = await import("../../../../home/apps/_shared/office-ui/home/home-model");
    const templates = [{ id: "memo", label: "Memo" }, { id: "blank", label: "Blank document" }];
    const acme = row("Documents/Acme MSA.docx");
    const acmeOld = row("Archive/acme-msa.docx");
    expect(rabbitSource("Redline the Acme MSA", [acme, acmeOld], templates)).toEqual({ kind: "file", item: acme });
    expect(rabbitSource("Turn last week's notes into a memo", [acme], templates)).toEqual({ kind: "template", id: "memo" });
    expect(rabbitSource("Update my memory notes", [acme], templates)).toBeNull();
  });

  // Fault (Codex P1): an open that wins the race against the rabbit's create gets the rabbit's prompt.
  it("never runs the rabbit's prompt against a document that replaced its new one", async () => {
    const bytes = await docxFromParagraphs(["Signed contract"]);
    installOfficeHome(true, { rows: [row("Documents/a.docx")] }, { "Documents/a.docx": bytes });
    const prompts: string[] = [];
    Object.assign((window as unknown as { MatrixOS: Record<string, unknown> }).MatrixOS, {
      capabilities: async () => ({ ai: true }),
      ai: { routes: async () => ({ routes: [], defaultRoute: null }), generate: async ({ prompt }: { prompt: string }) => { prompts.push(prompt); return { text: "{\"kind\":\"docx\",\"edits\":[]}" }; } },
    });
    // A Files open request lands while the blank document is being created, and wins.
    vi.spyOn(DocumentSession.prototype, "createNew").mockImplementationOnce(async function (this: DocumentSession) {
      await this.open("Documents/a.docx");
      return { status: "superseded" } as const;
    });
    renderApp();
    const box = await screen.findByRole("region", { name: "Ask a rabbit" });
    // A request naming no Home file or template starts blank (a "memo" request would start from the Memo template).
    fireEvent.change(within(box).getByRole("textbox"), { target: { value: "Draft a kickoff note" } });
    fireEvent.click(within(box).getByRole("button", { name: /Draft it/ }));
    await findSurface();
    await new Promise((resolve) => setTimeout(resolve, 300));
    expect(prompts.some((prompt) => prompt.includes("Draft a kickoff note"))).toBe(false);
  });

  // Fault: without AI access the box still offers a run that cannot work.
  it("shows the AI access prompt instead of the box when AI is not allowed", async () => {
    installOfficeHome(true, { rows: [row("Documents/a.docx")] });
    Object.assign((window as unknown as { MatrixOS: Record<string, unknown> }).MatrixOS, { capabilities: async () => ({ ai: false }) });
    renderApp();
    const box = await screen.findByRole("region", { name: "Ask a rabbit" });
    await waitFor(() => expect(box.textContent).toMatch(/AI access is not turned on for Docs|needs AI access/));
    expect(within(box).queryByRole("button", { name: /Draft it/ })).toBeNull();
  });
});

describe("Docs keyboard shortcut sheet (X-4)", () => {
  // Fault: Docs has no shortcut help, or "?" typed in the document opens it.
  it("opens with ? outside the document and lists Ask about this", async () => {
    installOfficeHome(true, { rows: [row("Documents/a.docx")] });
    renderApp();
    await screen.findByRole("region", { name: "Ask a rabbit" });
    fireEvent.keyDown(document.body, { key: "?" });
    const sheet = await screen.findByRole("dialog", { name: "Keyboard shortcuts" });
    expect(within(sheet).getByText("Ask about this (selection)")).toBeTruthy();
  });
});

describe("Docs home sources (H.1)", () => {
  // Fault: the Drive chip pretends Drive is listed, or does nothing.
  it("lists Matrix home and offers Connect Drive through Settings", async () => {
    installOfficeHome(true, { rows: [row("Documents/a.docx")] });
    const openApp = vi.fn();
    Object.assign((window as unknown as { MatrixOS: Record<string, unknown> }).MatrixOS, { openApp });
    renderApp();
    const sources = await screen.findByRole("group", { name: "Sources" });
    expect(within(sources).getByText("Matrix home")).toBeTruthy();
    fireEvent.click(within(sources).getByRole("button", { name: /Connect Drive/ }));
    expect(openApp).toHaveBeenCalledWith("Settings", "settings://integrations?connect=google_drive");
    expect(within(sources).getByRole("button", { name: /This computer/ })).toBeTruthy();
  });

  // Fault (Codex r8 P1 12): an owner with Drive connected was still asked to connect Drive.
  it("does not offer Connect Drive once Drive is connected, and offers it again after a disconnect", async () => {
    installOfficeHome(true, { rows: [row("Documents/a.docx")] });
    let services = [{ service: "google_drive", account_label: "Work", status: "active" }];
    Object.assign((window as unknown as { MatrixOS: Record<string, unknown> }).MatrixOS, { integrations: async () => services });
    renderApp();
    const sources = await screen.findByRole("group", { name: "Sources" });
    await waitFor(() => expect(within(sources).queryByRole("button", { name: /Connect Drive/ })).toBeNull());
    expect(within(sources).getByText("Matrix home")).toBeTruthy();
    services = [];
    act(() => { window.dispatchEvent(new Event("focus")); });
    expect(await within(sources).findByRole("button", { name: /Connect Drive/ })).toBeTruthy();
  });

  // Fault (Codex r9 P1 9): Drive connected but not granted to Docs looks like "no Drive", and Docs
  // asked the owner to connect a Drive they already have.
  it("offers Connect Drive only when Docs may use Drive and none is connected", async () => {
    installOfficeHome(true, { rows: [row("Documents/a.docx")] });
    let allowed = false;
    Object.assign((window as unknown as { MatrixOS: Record<string, unknown> }).MatrixOS, {
      integrations: async () => [],
      describeService: async () => (allowed ? { service: "google_drive", name: "Google Drive", actions: [] } : { error: "App integration access denied" }),
    });
    renderApp();
    const sources = await screen.findByRole("group", { name: "Sources" });
    await act(async () => { for (let i = 0; i < 20; i++) await new Promise((resolve) => setTimeout(resolve, 0)); });
    expect(within(sources).queryByRole("button", { name: /Connect Drive/ })).toBeNull();
    allowed = true;
    act(() => { window.dispatchEvent(new Event("focus")); });
    expect(await within(sources).findByRole("button", { name: /Connect Drive/ })).toBeTruthy();
  });

  // Fault: a failed integrations read claimed Drive was disconnected (or connected).
  it("shows no Drive chip while the connection cannot be read", async () => {
    installOfficeHome(true, { rows: [row("Documents/a.docx")] });
    vi.spyOn(console, "warn").mockImplementation(() => undefined);
    Object.assign((window as unknown as { MatrixOS: Record<string, unknown> }).MatrixOS, { integrations: async () => { throw new Error("offline"); } });
    renderApp();
    const sources = await screen.findByRole("group", { name: "Sources" });
    await waitFor(() => expect(within(sources).queryByRole("button", { name: /Connect Drive/ })).toBeNull());
  });
});
