// @vitest-environment jsdom
import React from "react";
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeAll, beforeEach, expect, it } from "vitest";
import { MemoryPage } from "../../../packages/ui/src/memory/MemoryPage.js";
import { createMemoryClient } from "../../../packages/ui/src/memory/memory-client.js";
import { memoryUsedByLine } from "../../../packages/ui/src/memory/memory-copy.js";
import { MemoryRepository } from "../../../packages/gateway/src/memory/repository.js";
import { createWs5TestApp } from "../../gateway/ws5/ws5-test-app.js";

beforeAll(() => {
  // jsdom has no modal dialog; the shared Dialog drives the native element.
  HTMLDialogElement.prototype.showModal = function (this: HTMLDialogElement) { this.setAttribute("open", ""); };
  HTMLDialogElement.prototype.close = function (this: HTMLDialogElement) { this.removeAttribute("open"); };
});

let h: Awaited<ReturnType<typeof createWs5TestApp>>;
let memory: MemoryRepository;
beforeEach(async () => { h = await createWs5TestApp(); memory = new MemoryRepository(h.fixture.db as never); });
afterEach(async () => { cleanup(); await h?.destroy(); });

const source = { kind: "chat" as const, label: "Plan my week" };
const client = () => createMemoryClient(h.request);

// Fault (vacuous truth): an empty memory claims success instead of saying nothing was learned.
it("shows the empty state, never an 'up to date' success, when nothing is remembered", async () => {
  render(<MemoryPage client={client()} />);
  expect(await screen.findByTestId("memory-empty")).toBeTruthy();
  expect(screen.getByText("Matrix hasn't learned anything yet")).toBeTruthy();
  // Figma L12.1 (3187:142047): "Memory" with the count line beside it, search and Pause in the header.
  expect(screen.getByRole("heading").textContent).toBe("Memory");
  expect(screen.getByTestId("memory-subtitle").textContent).toBe("What Matrix remembers about you · 0");
  expect(screen.getByRole("banner").contains(screen.getByLabelText("Search memories"))).toBe(true);
  expect(screen.queryByText(/up to date/i)).toBeNull();
  expect(screen.queryByRole("tab", { name: /Rabbits/ })).toBeNull();
});

it("lists memories with counts, source line and scope chip, and filters by tab", async () => {
  await memory.remember(h.owner(), { content: "Prefers short answers", kind: "preference", source, state: "active" });
  await memory.remember(h.owner(), { content: "Deploys with fly", kind: "fact", scope: "project", scopeRef: "matrix-os", source, state: "active" });
  render(<MemoryPage client={client()} />);
  expect(await screen.findByText("Prefers short answers")).toBeTruthy();
  expect(screen.getByTestId("memory-subtitle").textContent).toBe("What Matrix remembers about you · 2");
  expect(screen.getAllByRole("tab").map((t) => t.textContent)).toEqual(["All 2", "Pinned 0", "About you 1", "Work 1"]);
  expect(screen.getAllByText(/Learned in “Plan my week”/)).toHaveLength(2);
  expect(screen.getByText("Project · matrix-os")).toBeTruthy();
  fireEvent.click(screen.getByRole("tab", { name: "Work 1" }));
  await waitFor(() => expect(screen.queryByText("Prefers short answers")).toBeNull());
  expect(screen.getByText("Deploys with fly")).toBeTruthy();
});

// Fault: an edit conflict silently reverts the user's text.
it("keeps the user's edit visible on a conflict and saves it with Keep mine", async () => {
  const { item } = await memory.remember(h.owner(), { content: "Works from Stockholm", kind: "fact", source, state: "active" });
  render(<MemoryPage client={client()} />);
  await screen.findByText("Works from Stockholm");
  await memory.update(h.owner(), item.id, { baseRevision: item.revision, content: "Works from Oslo" });
  fireEvent.click(screen.getByLabelText("Edit"));
  expect(screen.getByText("Edits apply everywhere this memory is used.")).toBeTruthy();
  fireEvent.change(screen.getByLabelText("Edit memory"), { target: { value: "Works from Gothenburg" } });
  fireEvent.click(screen.getByText("Save"));
  const alert = await screen.findByText("Changed elsewhere");
  expect(screen.getByText("Works from Gothenburg")).toBeTruthy();
  fireEvent.click(within(alert.parentElement!).getByText("Keep mine"));
  await waitFor(() => expect(screen.queryByText("Changed elsewhere")).toBeNull());
  expect((await memory.list(h.owner(), {})).items[0]?.content).toBe("Works from Gothenburg");
});

// Fault: forget skips the confirm, ignores "don't learn again", or Undo loses the memory.
it("forgets through the confirm with suppression, then Undo restores it", async () => {
  await memory.remember(h.owner(), { content: "Has a dog named Rex", kind: "fact", source, state: "active" });
  render(<MemoryPage client={client()} />);
  await screen.findByText("Has a dog named Rex");
  fireEvent.click(screen.getByLabelText("Forget"));
  expect(await screen.findByText("Forget “Has a dog named Rex”?")).toBeTruthy();
  await waitFor(() => expect(screen.getByTestId("forget-used-by").textContent).toBe("Not used anywhere yet."));
  // Figma L12.4 (3187:144639) copy.
  const dialog = within(screen.getByRole("dialog"));
  expect(dialog.getByText("May be re-learned if mentioned.")).toBeTruthy();
  expect(dialog.getByText("Adds a rule to keep forgotten.")).toBeTruthy();
  expect(dialog.getByText("Brain notes stay untouched.")).toBeTruthy();
  fireEvent.click(screen.getByLabelText(/Forget and don't learn it again/));
  fireEvent.click(within(screen.getByRole("dialog")).getByRole("button", { name: "Forget" }));
  await waitFor(() => expect(screen.queryByText("Has a dog named Rex")).toBeNull());
  await expect(memory.remember(h.owner(), { content: "Has a dog named Rex", kind: "fact", source, state: "active" })).rejects.toMatchObject({ reason: "suppressed" });
  fireEvent.click(screen.getByText("Undo"));
  expect(await screen.findByText("Has a dog named Rex")).toBeTruthy();
});

it("pauses memory from the view", async () => {
  render(<MemoryPage client={client()} />);
  fireEvent.click(await screen.findByText("Pause memory"));
  expect(await screen.findByText("Resume memory")).toBeTruthy();
  expect((await memory.settings(h.owner())).paused).toBe(true);
});

it("names who uses a memory", () => {
  expect(memoryUsedByLine([{ consumerKind: "chat" }, { consumerKind: "rabbit", label: "Quill" }, { consumerKind: "rabbit", label: "Scout" }]))
    .toBe("Used by you in chats and by 2 rabbits: Quill and Scout.");
  expect(memoryUsedByLine([{ consumerKind: "rabbit", label: "Quill" }])).toBe("Used by 1 rabbit: Quill.");
});

const fact = (content: string, extra: Record<string, unknown> = {}) => ({ content, kind: "fact" as const, source, state: "active" as const, ...extra });
const networkError = () => Object.assign(new Error("offline"), { name: "TypeError" });

// Fault: owners with more than one page of memories can never see or forget the older ones.
it("pages beyond the first 100 memories with Show more, and keeps replay off the page", async () => {
  for (let i = 0; i < 103; i++) await memory.remember(h.owner(), fact(`Fact number ${i}`));
  render(<MemoryPage client={client()} />);
  await screen.findByText("Fact number 102");
  expect(screen.getAllByTestId("memory-row")).toHaveLength(100);
  expect(screen.getByTestId("memory-page").classList.contains("ph-no-capture")).toBe(true);
  fireEvent.click(screen.getByText("Show more"));
  await waitFor(() => expect(screen.getAllByTestId("memory-row")).toHaveLength(103));
  expect(screen.queryByText("Show more")).toBeNull();
});

// Fault: a failed save shows unsaved text as saved, and the same text can never be retried.
it("shows the saved row after a failed edit and lets the owner retry the same text", async () => {
  await memory.remember(h.owner(), fact("Works from Stockholm"));
  const real = client();
  let failNext = true;
  const flaky = { ...real, update: async (...args: Parameters<typeof real.update>) => { if (failNext) { failNext = false; throw networkError(); } return real.update(...args); } };
  render(<MemoryPage client={flaky} />);
  await screen.findByText("Works from Stockholm");
  fireEvent.click(screen.getByLabelText("Edit"));
  fireEvent.change(screen.getByLabelText("Edit memory"), { target: { value: "Works from Oslo" } });
  fireEvent.click(screen.getByText("Save"));
  await screen.findByText("Couldn't save that change. Try again.");
  expect((screen.getByLabelText("Edit memory") as HTMLTextAreaElement).value).toBe("Works from Oslo");
  fireEvent.click(screen.getByText("Save"));
  await screen.findByText("Works from Oslo");
  expect((await memory.list(h.owner(), {})).items[0]?.content).toBe("Works from Oslo");
});

// Fault (Greptile #4152): saving another row cleared the failed row's kept draft and unmounted its editor.
it("keeps a failed row's draft while another row saves", async () => {
  await memory.remember(h.owner(), fact("Works from Stockholm"));
  await memory.remember(h.owner(), fact("Likes tea"));
  const real = client();
  let failFirst = true;
  const flaky = { ...real, update: async (...args: Parameters<typeof real.update>) => { if (failFirst) { failFirst = false; throw networkError(); } return real.update(...args); } };
  render(<MemoryPage client={flaky} />);
  await screen.findByText("Works from Stockholm");
  const rowOf = (text: string) => screen.getByText(text).closest("li")!;
  fireEvent.click(within(rowOf("Works from Stockholm")).getByLabelText("Edit"));
  fireEvent.change(screen.getByLabelText("Edit memory"), { target: { value: "Works from Oslo" } });
  fireEvent.click(screen.getByText("Save"));
  await screen.findByText("Couldn't save that change. Try again.");
  fireEvent.click(within(rowOf("Likes tea")).getByLabelText("Edit"));
  const editors = screen.getAllByLabelText("Edit memory") as HTMLTextAreaElement[];
  const teaEditor = editors.find((editor) => editor.value === "Likes tea")!;
  fireEvent.change(teaEditor, { target: { value: "Likes green tea" } });
  fireEvent.click(within(teaEditor.closest("li")!).getByText("Save"));
  await screen.findByText("Likes green tea");
  expect((screen.getAllByLabelText("Edit memory") as HTMLTextAreaElement[]).map((editor) => editor.value)).toContain("Works from Oslo");
});

// Fault: editing to an existing memory's text offers Keep mine, which can never succeed.
it("says a duplicate is already remembered instead of offering conflict choices", async () => {
  await memory.remember(h.owner(), fact("Likes tea"));
  await memory.remember(h.owner(), fact("Likes coffee"));
  render(<MemoryPage client={client()} />);
  await screen.findByText("Likes coffee");
  fireEvent.click(screen.getAllByLabelText("Edit")[0]!);
  fireEvent.change(screen.getByLabelText("Edit memory"), { target: { value: "Likes tea" } });
  fireEvent.click(screen.getByText("Save"));
  await screen.findByText("Matrix already remembers this.");
  expect(screen.queryByText("Changed elsewhere")).toBeNull();
});

// Fault: Keep mine stays stuck after the memory changes again; tab counts go stale after a pin.
it("refreshes the conflict when it changes again, and updates tab counts after a pin", async () => {
  const { item } = await memory.remember(h.owner(), fact("Works from Stockholm"));
  render(<MemoryPage client={client()} />);
  await screen.findByText("Works from Stockholm");
  const second = await memory.update(h.owner(), item.id, { baseRevision: item.revision, content: "Works from Oslo" });
  fireEvent.click(screen.getByLabelText("Edit"));
  fireEvent.change(screen.getByLabelText("Edit memory"), { target: { value: "Works from Gothenburg" } });
  fireEvent.click(screen.getByText("Save"));
  const alert = await screen.findByText("Changed elsewhere");
  await memory.update(h.owner(), item.id, { baseRevision: second.revision, content: "Works from Bergen" });
  fireEvent.click(within(alert.parentElement!).getByText("Keep mine"));
  await new Promise((resolve) => setTimeout(resolve, 300));
  fireEvent.click(within(screen.getByText("Changed elsewhere").parentElement!).getByText("Keep mine"));
  await waitFor(() => expect(screen.queryByText("Changed elsewhere")).toBeNull());
  expect((await memory.list(h.owner(), {})).items[0]?.content).toBe("Works from Gothenburg");
  fireEvent.click(screen.getByLabelText("Pin"));
  await waitFor(() => expect(screen.getByRole("tab", { name: /Pinned/ }).textContent).toContain("1"));
});

// Fault: a Forget whose response was lost cannot be retried; a failed Undo loses its button.
it("retries a lost Forget with the same request id and keeps Undo after a failed restore", async () => {
  await memory.remember(h.owner(), fact("Has a cat"));
  const real = client();
  const ids: string[] = [];
  let loseForget = true;
  let failRestore = true;
  const flaky = {
    ...real,
    forget: async (...args: Parameters<typeof real.forget>) => {
      ids.push(args[1].clientRequestId);
      const result = await real.forget(...args);
      if (loseForget) { loseForget = false; throw networkError(); }
      return result;
    },
    restore: async (...args: Parameters<typeof real.restore>) => { if (failRestore) { failRestore = false; throw networkError(); } return real.restore(...args); },
  };
  render(<MemoryPage client={flaky} />);
  await screen.findByText("Has a cat");
  const forgetOnce = async () => {
    fireEvent.click(screen.getByLabelText("Forget"));
    await screen.findByRole("dialog");
    fireEvent.click(within(screen.getByRole("dialog")).getByRole("button", { name: "Forget" }));
  };
  await forgetOnce();
  await screen.findByText("Couldn't forget that memory. Try again.");
  await forgetOnce();
  await screen.findByText("Undo");
  expect(ids).toHaveLength(2);
  expect(ids[1]).toBe(ids[0]);
  fireEvent.click(screen.getByText("Undo"));
  await new Promise((resolve) => setTimeout(resolve, 200));
  expect(screen.getByText("Undo")).toBeTruthy();
  fireEvent.click(screen.getByText("Undo"));
  expect(await screen.findByText("Has a cat")).toBeTruthy();
});

// Fault: a suggested fact can never be kept or dismissed, so it is either lost or silently used.
it("keeps or dismisses suggestions, and shows no section when there are none", async () => {
  const keep = await memory.remember(h.owner(), { content: "Might prefer dark mode", kind: "preference", source, state: "suggested" });
  await memory.remember(h.owner(), { content: "Might live in Oslo", kind: "fact", source, state: "suggested" });
  render(<MemoryPage client={client()} />);
  expect(await screen.findByText("Matrix wants to remember · 2")).toBeTruthy();
  expect(screen.getByText("Nothing here is used until you keep it.")).toBeTruthy();
  // Greptile #4155: suggestions scroll with the saved list, so many of them cannot squeeze it to zero height.
  expect(screen.getByTestId("memory-suggestions").closest(".overflow-y-auto")).not.toBeNull();
  fireEvent.click(within((await screen.findByText("Might prefer dark mode")).closest("li")!).getByText("Keep"));
  await waitFor(() => expect(screen.getAllByTestId("memory-row").map((row) => row.textContent)).toEqual([expect.stringContaining("Might prefer dark mode")]));
  fireEvent.click(within(screen.getByText("Might live in Oslo").closest("li")!).getByText("Dismiss"));
  await waitFor(() => expect(screen.queryByTestId("memory-suggestions")).toBeNull());
  expect((await memory.list(h.owner(), { state: "suggested" })).items).toEqual([]);
  expect((await memory.get(h.owner(), keep.item.id)).state).toBe("active");
});

// Fault: a brief failure leaves the suggestions section unavailable until the page remounts.
it("retries suggestions after a failed load", async () => {
  await memory.remember(h.owner(), { content: "Might prefer dark mode", kind: "preference", source, state: "suggested" });
  const real = client();
  let failList = true;
  const flaky = { ...real, list: async (...args: Parameters<typeof real.list>) => {
    if (args[0]?.state === "suggested" && failList) { failList = false; throw Object.assign(new Error("offline"), { name: "TypeError" }); }
    return real.list(...args);
  } };
  render(<MemoryPage client={flaky} />);
  fireEvent.click(await screen.findByText("Retry"));
  expect(await screen.findByText("Might prefer dark mode")).toBeTruthy();
  expect(screen.queryByText("Retry")).toBeNull();
});

// Fault (Codex P0-3, stack #4227): a second failed save replaced the first row's kept draft and remounted its editor empty.
it("keeps both rows' drafts when two saves fail", async () => {
  await memory.remember(h.owner(), fact("Works from Stockholm"));
  await memory.remember(h.owner(), fact("Likes tea"));
  const real = client();
  const offline = { ...real, update: async () => { throw networkError(); } };
  render(<MemoryPage client={offline} />);
  await screen.findByText("Works from Stockholm");
  const rowOf = (text: string) => screen.getByText(text).closest("li")!;
  fireEvent.click(within(rowOf("Works from Stockholm")).getByLabelText("Edit"));
  fireEvent.change(screen.getByLabelText("Edit memory"), { target: { value: "Works from Oslo" } });
  fireEvent.click(screen.getByText("Save"));
  await screen.findByText("Couldn't save that change. Try again.");
  fireEvent.click(within(rowOf("Likes tea")).getByLabelText("Edit"));
  const teaEditor = (screen.getAllByLabelText("Edit memory") as HTMLTextAreaElement[]).find((editor) => editor.value === "Likes tea")!;
  fireEvent.change(teaEditor, { target: { value: "Likes green tea" } });
  fireEvent.click(within(teaEditor.closest("li")!).getByText("Save"));
  await waitFor(() => expect((screen.getAllByLabelText("Edit memory") as HTMLTextAreaElement[]).map((editor) => editor.value).sort())
    .toEqual(["Likes green tea", "Works from Oslo"]));
});

// Fault (Codex P0-3): a second conflict replaced the first row's Keep mine, losing that row's text.
it("keeps a conflict open on each row that has one", async () => {
  const a = await memory.remember(h.owner(), fact("Works from Stockholm"));
  const b = await memory.remember(h.owner(), fact("Likes tea"));
  render(<MemoryPage client={client()} />);
  await screen.findByText("Works from Stockholm");
  await memory.update(h.owner(), a.item.id, { baseRevision: a.item.revision, content: "Works from Bergen" });
  await memory.update(h.owner(), b.item.id, { baseRevision: b.item.revision, content: "Likes coffee" });
  const rowOf = (text: string) => screen.getByText(text).closest("li")!;
  const pairs = [["Works from Stockholm", "Works from Oslo"], ["Likes tea", "Likes green tea"]] as const;
  for (const [index, [saved, mine]] of pairs.entries()) {
    fireEvent.click(within(rowOf(saved)).getByLabelText("Edit"));
    const editor = (screen.getAllByLabelText("Edit memory") as HTMLTextAreaElement[]).find((node) => node.value === saved)!;
    fireEvent.change(editor, { target: { value: mine } });
    fireEvent.click(within(editor.closest("li")!).getByText("Save"));
    await waitFor(() => expect(screen.getAllByText("Changed elsewhere")).toHaveLength(index + 1));
  }
  // Each row's Keep mine saves that row's text.
  for (const button of screen.getAllByText("Keep mine")) fireEvent.click(button);
  await waitFor(async () => expect((await memory.list(h.owner(), {})).items.map((row) => row.content).sort()).toEqual(["Likes green tea", "Works from Oslo"]));
});

// Fault (Codex P2): pinning a memory changed in another window said the 50-pin cap was reached.
// A pin never changes the text, so a newer revision from elsewhere is re-read and the pin applied to it.
it("does not blame the pin cap when a pin hits a stale revision, and still pins", async () => {
  const { item } = await memory.remember(h.owner(), fact("Works from Stockholm"));
  render(<MemoryPage client={client()} />);
  await screen.findByText("Works from Stockholm");
  await memory.update(h.owner(), item.id, { baseRevision: item.revision, content: "Works from Oslo" });
  fireEvent.click(screen.getByLabelText("Pin"));
  await screen.findByText("Works from Oslo");
  await waitFor(async () => expect((await memory.get(h.owner(), item.id)).pinned).toBe(true));
  expect(screen.queryByText("You can pin up to 50 memories. Unpin one first.")).toBeNull();
  expect(screen.queryByText("Couldn't save that change. Try again.")).toBeNull();
});

// Fault (Greptile #4152): a pin that hit a stale revision reloaded the first 100 rows, dropping rows loaded with
// Show more and unmounting an open editor with the owner's text.
it("refreshes only the stale row after a pin conflict, keeping loaded rows and open edits", async () => {
  const { item: oldest } = await memory.remember(h.owner(), fact("The oldest fact"));
  for (let i = 0; i < 101; i++) await memory.remember(h.owner(), fact(`Fact number ${i}`));
  render(<MemoryPage client={client()} />);
  await screen.findByText("Fact number 100");
  fireEvent.click(screen.getByText("Show more"));
  await screen.findByText("The oldest fact");
  fireEvent.click(within(screen.getByText("The oldest fact").closest("li")!).getByLabelText("Edit"));
  fireEvent.change(screen.getByLabelText("Edit memory"), { target: { value: "The oldest fact, half typed" } });
  const newest = (await memory.list(h.owner(), {})).items[0]!;
  await memory.update(h.owner(), newest.id, { baseRevision: newest.revision, content: "Fact number 100, edited elsewhere" });
  fireEvent.click(within(screen.getByText("Fact number 100").closest("li")!).getByLabelText("Pin"));
  await screen.findByText("Fact number 100, edited elsewhere");
  await waitFor(async () => expect((await memory.get(h.owner(), newest.id)).pinned).toBe(true));
  expect(screen.getAllByTestId("memory-row")).toHaveLength(102);
  expect((screen.getByLabelText("Edit memory") as HTMLTextAreaElement).value).toBe("The oldest fact, half typed");
  void oldest;
});

// Fault (Greptile #4152): a second save on the same row met a conflict (the first save had committed but its response
// was slow); when the first response finally arrived it replaced the row and cleared the conflict, losing the newer text.
it("ignores an older save's late response on the same row", async () => {
  await memory.remember(h.owner(), fact("Works from Stockholm"));
  const real = client();
  const firstCommitted = Promise.withResolvers<void>();
  const releaseFirst = Promise.withResolvers<void>();
  let calls = 0;
  const slowFirst = { ...real, update: async (...args: Parameters<typeof real.update>) => {
    calls += 1;
    if (calls === 1) {
      const saved = await real.update(...args);
      firstCommitted.resolve();
      await releaseFirst.promise;
      return saved;
    }
    return real.update(...args);
  } };
  render(<MemoryPage client={slowFirst} />);
  await screen.findByText("Works from Stockholm");
  fireEvent.click(screen.getByLabelText("Edit"));
  fireEvent.change(screen.getByLabelText("Edit memory"), { target: { value: "Works from Oslo" } });
  fireEvent.click(screen.getByText("Save"));
  await firstCommitted.promise;
  try {
    fireEvent.click(screen.getByLabelText("Edit"));
    fireEvent.change(screen.getByLabelText("Edit memory"), { target: { value: "Works from Bergen" } });
    fireEvent.click(screen.getByText("Save"));
    // The second save was based on the owner's own first save, so it lands on the newer revision without a conflict.
    await waitFor(async () => expect((await memory.list(h.owner(), {})).items[0]?.content).toBe("Works from Bergen"));
  } finally {
    await act(async () => { releaseFirst.resolve(); });
  }
  // The first save's late response must not put "Works from Oslo" back.
  await new Promise((resolve) => setTimeout(resolve, 50));
  expect(screen.getByText("Works from Bergen")).toBeTruthy();
  expect(screen.queryByText("Works from Oslo")).toBeNull();
  expect(screen.queryByText("Changed elsewhere")).toBeNull();
});

// Fault: an older 409 lookup finishes late and replaces the newer conflict's draft.
it("keeps the newest draft when an older conflict lookup returns last", async () => {
  const { item } = await memory.remember(h.owner(), fact("Works from Stockholm"));
  const real = client();
  const firstLookupStarted = Promise.withResolvers<void>();
  const releaseFirstLookup = Promise.withResolvers<void>();
  let reads = 0;
  const delayed = { ...real, get: async (id: string) => {
    if (++reads === 1) {
      const serverItem = await real.get(id);
      firstLookupStarted.resolve();
      await releaseFirstLookup.promise;
      return serverItem;
    }
    return real.get(id);
  } };
  const save = (content: string) => {
    fireEvent.click(screen.getByLabelText("Edit"));
    fireEvent.change(screen.getByLabelText("Edit memory"), { target: { value: content } });
    fireEvent.click(screen.getByText("Save"));
  };
  render(<MemoryPage client={delayed} />);
  await screen.findByText("Works from Stockholm");
  await memory.update(h.owner(), item.id, { baseRevision: item.revision, content: "Works from Oslo" });
  save("Works from Bergen");
  await firstLookupStarted.promise;
  try {
    save("Works from Gothenburg");
    await screen.findByText("Changed elsewhere");
  } finally {
    await act(async () => { releaseFirstLookup.resolve(); });
  }
  expect(screen.getByText("Works from Gothenburg")).toBeTruthy();
  fireEvent.click(screen.getByText("Keep mine"));
  await waitFor(() => expect(screen.queryByText("Changed elsewhere")).toBeNull());
  expect((await memory.get(h.owner(), item.id)).content).toBe("Works from Gothenburg");
});

// Fault (Greptile #4152): Show more while the new tab loads sends the previous tab's cursor with the new tab's filter,
// and the late page skips the memories between the two pages.
it("never loads more with the previous tab's cursor while the new tab is loading", async () => {
  for (let i = 0; i < 101; i++) await memory.remember(h.owner(), fact(`Rule number ${i}`, { kind: "instruction" }));
  await memory.remember(h.owner(), fact("Lives in Oslo"));
  const real = client();
  const allLoaded = Promise.withResolvers<void>();
  let holdAll = false;
  const cursors: Array<{ tab?: string; cursor?: string }> = [];
  const gated = { ...real, list: async (...args: Parameters<typeof real.list>) => {
    const [input] = args;
    if (input?.cursor) cursors.push({ tab: input.tab, cursor: input.cursor });
    if (holdAll && input?.tab === "all" && !input.cursor && input.limit === 100) await allLoaded.promise;
    return real.list(...args);
  } };
  render(<MemoryPage client={gated} />);
  await screen.findByText("Lives in Oslo");
  fireEvent.click(screen.getByRole("tab", { name: /^Work/ }));
  await waitFor(() => expect(screen.queryByText("Lives in Oslo")).toBeNull());
  await screen.findByText("Show more");
  holdAll = true;
  fireEvent.click(screen.getByRole("tab", { name: /^All/ }));
  const more = screen.queryByText("Show more");
  if (more) fireEvent.click(more);
  await act(async () => { allLoaded.resolve(); });
  await screen.findByText("Lives in Oslo");
  expect(cursors.filter((call) => call.tab === "all")).toEqual([]);
});

// Fault (Codex P1-1): a delayed Keep mine response arrives after a newer conflict on the same row and clears it.
it("ignores a late Keep mine response once the row has a newer conflict", async () => {
  const { item } = await memory.remember(h.owner(), fact("Works from Stockholm"));
  const real = client();
  const keepCommitted = Promise.withResolvers<void>();
  const releaseKeep = Promise.withResolvers<void>();
  let holdNext = false;
  const delayed = { ...real, update: async (...args: Parameters<typeof real.update>) => {
    if (!holdNext) return real.update(...args);
    holdNext = false;
    const saved = await real.update(...args);
    keepCommitted.resolve();
    await releaseKeep.promise;
    return saved;
  } };
  const save = (content: string) => {
    fireEvent.click(screen.getByLabelText("Edit"));
    fireEvent.change(screen.getByLabelText("Edit memory"), { target: { value: content } });
    fireEvent.click(screen.getByText("Save"));
  };
  render(<MemoryPage client={delayed} />);
  await screen.findByText("Works from Stockholm");
  const oslo = await memory.update(h.owner(), item.id, { baseRevision: item.revision, content: "Works from Oslo" });
  save("Works from Bergen");
  await screen.findByText("Changed elsewhere");
  holdNext = true;
  fireEvent.click(screen.getByText("Keep mine"));
  await keepCommitted.promise;
  try {
    await memory.update(h.owner(), item.id, { baseRevision: oslo.revision + 1, content: "Works from Malmo" });
    save("Works from Gothenburg");
    await screen.findByText("Works from Gothenburg");
    await screen.findByText("Changed elsewhere");
  } finally {
    await act(async () => { releaseKeep.resolve(); });
  }
  expect(screen.getByText("Changed elsewhere")).toBeTruthy();
  expect(screen.getByText("Works from Gothenburg")).toBeTruthy();
});

// Fault (Codex P1-1): a delayed save failure remounts the row and replaces the text the owner started typing.
it("keeps what the owner is typing when an earlier save fails late", async () => {
  await memory.remember(h.owner(), fact("Works from Stockholm"));
  const real = client();
  const releaseFailure = Promise.withResolvers<void>();
  let failFirst = true;
  const flaky = { ...real, update: async (...args: Parameters<typeof real.update>) => {
    if (failFirst) { failFirst = false; await releaseFailure.promise; throw networkError(); }
    return real.update(...args);
  } };
  render(<MemoryPage client={flaky} />);
  await screen.findByText("Works from Stockholm");
  fireEvent.click(screen.getByLabelText("Edit"));
  fireEvent.change(screen.getByLabelText("Edit memory"), { target: { value: "Works from Oslo" } });
  fireEvent.click(screen.getByText("Save"));
  fireEvent.click(await screen.findByLabelText("Edit"));
  fireEvent.change(screen.getByLabelText("Edit memory"), { target: { value: "Works from Bergen, typing" } });
  await act(async () => { releaseFailure.resolve(); });
  await screen.findByText("Couldn't save that change. Try again.");
  expect((screen.getByLabelText("Edit memory") as HTMLTextAreaElement).value).toBe("Works from Bergen, typing");
});

// Fault (Codex r3 P1-2): pinning a row while its edit is saving uses the same revision; the pin wins and the edit's
// conflict is ignored, so the new text silently disappears.
it("keeps an edit that is still saving when the same row is pinned", async () => {
  const { item } = await memory.remember(h.owner(), fact("Works from Stockholm"));
  const real = client();
  const releaseEdit = Promise.withResolvers<void>();
  let holdEdit = true;
  const gated = { ...real, update: async (...args: Parameters<typeof real.update>) => {
    if (holdEdit && args[1].content !== undefined) { holdEdit = false; await releaseEdit.promise; }
    return real.update(...args);
  } };
  render(<MemoryPage client={gated} />);
  await screen.findByText("Works from Stockholm");
  fireEvent.click(screen.getByLabelText("Edit"));
  fireEvent.change(screen.getByLabelText("Edit memory"), { target: { value: "Works from Oslo" } });
  fireEvent.click(screen.getByText("Save"));
  fireEvent.click(await screen.findByLabelText("Pin"));
  await act(async () => { releaseEdit.resolve(); });
  await waitFor(async () => {
    const saved = await memory.get(h.owner(), item.id);
    expect(saved.content).toBe("Works from Oslo");
    expect(saved.pinned).toBe(true);
  });
  expect(screen.getByText("Works from Oslo")).toBeTruthy();
  expect(screen.queryByText("Changed elsewhere")).toBeNull();
});

// Fault (Codex r3 P1-3): a late unpin refresh from the Pinned tab filters the All tab's rows after a tab switch.
it("applies a late pin refresh only to the tab it came from", async () => {
  await memory.remember(h.owner(), fact("Pinned fact", { pinned: true }));
  await memory.remember(h.owner(), fact("Plain fact"));
  const real = client();
  const releaseUnpin = Promise.withResolvers<void>();
  const gated = { ...real, update: async (...args: Parameters<typeof real.update>) => {
    if (args[1].pinned === false) await releaseUnpin.promise;
    return real.update(...args);
  } };
  render(<MemoryPage client={gated} />);
  await screen.findByText("Plain fact");
  fireEvent.click(screen.getByRole("tab", { name: /^Pinned/ }));
  await waitFor(() => expect(screen.queryByText("Plain fact")).toBeNull());
  fireEvent.click(screen.getByLabelText("Unpin"));
  fireEvent.click(screen.getByRole("tab", { name: /^All/ }));
  await screen.findByText("Plain fact");
  await act(async () => { releaseUnpin.resolve(); });
  await waitFor(async () => expect((await memory.list(h.owner(), { tab: "pinned" })).items).toEqual([]));
  await new Promise((resolve) => setTimeout(resolve, 50));
  const rows = screen.getAllByTestId("memory-row").map((row) => row.textContent ?? "");
  expect(rows).toHaveLength(2);
  expect(rows.some((text) => text.includes("Plain fact"))).toBe(true);
  expect(rows.some((text) => text.includes("Pinned fact"))).toBe(true);
});
