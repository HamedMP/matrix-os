// @vitest-environment jsdom
import React from "react";
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { ArchivedChatsPage, type ChatArchiveClient } from "../../../packages/ui/src/chat/ArchivedChatsPage";
import { ARCHIVE_DELETE_HOLD_MS, archivedRestoredSentence } from "../../../packages/ui/src/chat/archive-studio";

beforeEach(() => {
  HTMLDialogElement.prototype.showModal = function () { this.open = true; };
  HTMLDialogElement.prototype.close = function () { this.open = false; };
});
afterEach(() => { cleanup(); vi.useRealTimers(); });
const archived = { chat: { id: "chat_archive", title: "Archived design", lifecycle: "archived", revision: 3, archivedAt: new Date().toISOString(), updatedAt: new Date().toISOString() }, projectId: "project_alpha" };
const projects = [{ id: "project_alpha", slug: "alpha", name: "matrix-os" }];
function client() {
  return { list: vi.fn(async () => ({ items: [archived] })), search: vi.fn(async () => ({ items: [archived] })),
    updateLifecycle: vi.fn(async () => ({ ...archived, chat: { ...archived.chat, revision: 4, lifecycle: "active" } })), delete: vi.fn(async () => ({})) };
}

it("uses the L11.1 copy, place labels and kind counts in Studio, and the shipped copy otherwise", async () => {
  render(<ArchivedChatsPage client={client() as unknown as ChatArchiveClient} projects={projects} studio={{ computerLabel: "build-server" }}/>);
  expect(await screen.findByText("Stopped and hidden from the sidebar. Files stay on each computer.")).toBeTruthy();
  expect(screen.getByPlaceholderText("Search archived")).toBeTruthy();
  expect(await screen.findByText(/Chat · matrix-os/)).toBeTruthy();
  expect(screen.getByRole("tablist", { name: "Archived kinds" }).textContent).toBe("All 1Chats 1");
  cleanup();
  render(<ArchivedChatsPage client={client() as unknown as ChatArchiveClient} projects={projects}/>);
  expect(await screen.findByText("Restore a chat to put it back where it was.")).toBeTruthy();
  expect(screen.queryByRole("tablist", { name: "Archived kinds" })).toBeNull();
});

// Fault: the restore toast hides where the chat went, or Open does not reach it.
it("says where a restored chat went and offers Undo, Open and Dismiss", async () => {
  const onOpenChat = vi.fn();
  render(<ArchivedChatsPage client={client() as unknown as ChatArchiveClient} projects={projects} studio={{ computerLabel: "build-server", onOpenChat }}/>);
  fireEvent.click(await screen.findByRole("button", { name: "Restore Archived design" }));
  expect(await screen.findByText("Restored “Archived design” · Back in matrix-os on build-server.")).toBeTruthy();
  fireEvent.click(screen.getByRole("button", { name: "Open" }));
  expect(onOpenChat).toHaveBeenCalledWith("chat_archive");
  expect(screen.queryByText(/Restored “Archived design”/)).toBeNull();
  expect(archivedRestoredSentence("x", undefined, undefined)).toBe("Restored “x” · Back in your chats.");
});

// Fault: delete forever is sent before the Undo window ends, or Undo / leaving the page still deletes.
it("holds a confirmed delete for 5 s: Undo or leaving sends nothing, otherwise it is sent once", async () => {
  const api = client();
  const view = render(<ArchivedChatsPage client={api as unknown as ChatArchiveClient} projects={projects} studio={{}}/>);
  fireEvent.click(await screen.findByRole("button", { name: "Delete Archived design" }));
  vi.useFakeTimers();
  fireEvent.click(screen.getByRole("button", { name: "Delete forever" }));
  expect(screen.getByText("Deleting “Archived design” forever in 5 s")).toBeTruthy();
  expect(screen.queryByRole("button", { name: "Restore Archived design" })).toBeNull();
  fireEvent.click(screen.getByRole("button", { name: "Undo" }));
  await act(async () => { vi.advanceTimersByTime(ARCHIVE_DELETE_HOLD_MS + 100); });
  expect(api.delete).not.toHaveBeenCalled();
  expect(screen.getByRole("button", { name: "Restore Archived design" })).toBeTruthy();

  fireEvent.click(screen.getByRole("button", { name: "Delete Archived design" }));
  fireEvent.click(screen.getByRole("button", { name: "Delete forever" }));
  await act(async () => { vi.advanceTimersByTime(ARCHIVE_DELETE_HOLD_MS + 100); });
  vi.useRealTimers();
  await waitFor(() => expect(api.delete).toHaveBeenCalledTimes(1));

  view.unmount();
});

it("sends nothing when the page closes during the hold", async () => {
  const api = client();
  const view = render(<ArchivedChatsPage client={api as unknown as ChatArchiveClient} projects={projects} studio={{}}/>);
  fireEvent.click(await screen.findByRole("button", { name: "Delete Archived design" }));
  vi.useFakeTimers();
  fireEvent.click(screen.getByRole("button", { name: "Delete forever" }));
  view.unmount();
  await act(async () => { vi.advanceTimersByTime(ARCHIVE_DELETE_HOLD_MS * 2); });
  expect(api.delete).not.toHaveBeenCalled();
});

// Fault: a held delete that comes due while another archive action runs is dropped without a word.
it("sends a held delete after a running restore finishes instead of dropping it", async () => {
  const other = { ...archived, chat: { ...archived.chat, id: "chat_archive_b", title: "Other design" } };
  let finishRestore!: () => void;
  const api = { ...client(), list: vi.fn(async () => ({ items: [archived, other] })), search: vi.fn(async () => ({ items: [archived, other] })),
    updateLifecycle: vi.fn(() => new Promise((resolve) => { finishRestore = () => resolve({ ...other, chat: { ...other.chat, revision: 4, lifecycle: "active" } }); })) };
  render(<ArchivedChatsPage client={api as unknown as ChatArchiveClient} projects={projects} studio={{}}/>);
  fireEvent.click(await screen.findByRole("button", { name: "Delete Archived design" }));
  vi.useFakeTimers();
  fireEvent.click(screen.getByRole("button", { name: "Delete forever" }));
  fireEvent.click(screen.getByRole("button", { name: "Restore Other design" }));
  await act(async () => { vi.advanceTimersByTime(ARCHIVE_DELETE_HOLD_MS + 100); });
  expect(api.delete).not.toHaveBeenCalled();
  await act(async () => { finishRestore(); await Promise.resolve(); await Promise.resolve(); });
  await act(async () => { vi.advanceTimersByTime(600); });
  vi.useRealTimers();
  await waitFor(() => expect(api.delete).toHaveBeenCalledTimes(1));
});

// Fault: confirming a second deletion during the hold silently cancels the first one.
it("deletes both chats when a second deletion is confirmed during the hold", async () => {
  const other = { ...archived, chat: { ...archived.chat, id: "chat_archive_b", title: "Other design" } };
  const api = { ...client(), list: vi.fn(async () => ({ items: [archived, other] })), search: vi.fn(async () => ({ items: [archived, other] })) };
  render(<ArchivedChatsPage client={api as unknown as ChatArchiveClient} projects={projects} studio={{}}/>);
  fireEvent.click(await screen.findByRole("button", { name: "Delete Archived design" }));
  vi.useFakeTimers();
  fireEvent.click(screen.getByRole("button", { name: "Delete forever" }));
  vi.useRealTimers();
  fireEvent.click(await screen.findByRole("button", { name: "Delete Other design" }));
  vi.useFakeTimers();
  fireEvent.click(screen.getByRole("button", { name: "Delete forever" }));
  await act(async () => { vi.advanceTimersByTime(ARCHIVE_DELETE_HOLD_MS + 100); });
  vi.useRealTimers();
  await waitFor(() => expect(api.delete).toHaveBeenCalled());
  const deleted = api.delete.mock.calls.map((call) => JSON.stringify(call));
  expect(deleted.join(" ")).toContain('"chat_archive"');
  expect(deleted.join(" ")).toContain('"chat_archive_b"');
});
