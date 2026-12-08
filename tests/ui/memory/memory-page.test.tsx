// @vitest-environment jsdom
import React from "react";
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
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
  expect(screen.getByRole("heading").textContent).toBe("What Matrix remembers about you · 0");
  expect(screen.queryByText(/up to date/i)).toBeNull();
  expect(screen.queryByRole("tab", { name: /Rabbits/ })).toBeNull();
});

it("lists memories with counts, source line and scope chip, and filters by tab", async () => {
  await memory.remember(h.owner(), { content: "Prefers short answers", kind: "preference", source, state: "active" });
  await memory.remember(h.owner(), { content: "Deploys with fly", kind: "fact", scope: "project", scopeRef: "matrix-os", source, state: "active" });
  render(<MemoryPage client={client()} />);
  expect(await screen.findByText("Prefers short answers")).toBeTruthy();
  expect(screen.getByRole("heading").textContent).toBe("What Matrix remembers about you · 2");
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

// Fault: a suggested fact can never be kept or dismissed, so it is either lost or silently used.
it("keeps or dismisses suggestions, and shows no section when there are none", async () => {
  const keep = await memory.remember(h.owner(), { content: "Might prefer dark mode", kind: "preference", source, state: "suggested" });
  await memory.remember(h.owner(), { content: "Might live in Oslo", kind: "fact", source, state: "suggested" });
  render(<MemoryPage client={client()} />);
  expect(await screen.findByText("Matrix wants to remember · 2")).toBeTruthy();
  expect(screen.getByText("Nothing here is used until you keep it.")).toBeTruthy();
  fireEvent.click(within((await screen.findByText("Might prefer dark mode")).closest("li")!).getByText("Keep"));
  await waitFor(() => expect(screen.getAllByTestId("memory-row").map((row) => row.textContent)).toEqual([expect.stringContaining("Might prefer dark mode")]));
  fireEvent.click(within(screen.getByText("Might live in Oslo").closest("li")!).getByText("Dismiss"));
  await waitFor(() => expect(screen.queryByTestId("memory-suggestions")).toBeNull());
  expect((await memory.list(h.owner(), { state: "suggested" })).items).toEqual([]);
  expect((await memory.get(h.owner(), keep.item.id)).state).toBe("active");
});
