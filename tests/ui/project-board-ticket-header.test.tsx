// @vitest-environment jsdom
import React from "react";
import { act, cleanup, fireEvent, render, renderHook, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { ProjectBoard } from "../../packages/ui/src/project-board/ProjectBoard";
import { TicketHeader } from "../../packages/ui/src/project-board/TicketHeader";
import { useChatTicket } from "../../packages/ui/src/project-board/use-chat-ticket";
import { ProjectBoardRequestError, TaskConflictError } from "../../packages/ui/src/project-board/client";
import { boardTask, deferred, fakeBoardClient } from "./project-board-fake-client";

afterEach(cleanup);

describe("every task is a chat", () => {
  it("opens a card's chat when the surface can, and its details when it cannot", async () => {
    const task = boardTask("t1", { title: "Fix login" });
    const { client } = fakeBoardClient(() => [task]);
    const onOpenChat = vi.fn();
    const { unmount } = render(<ProjectBoard client={client} onOpenChat={onOpenChat} />);
    fireEvent.click(await screen.findByText("Fix login"));
    expect(onOpenChat).toHaveBeenCalledWith(task);
    expect(screen.queryByRole("dialog")).toBeNull();
    unmount();

    render(<ProjectBoard client={client} />);
    fireEvent.click(await screen.findByText("Fix login"));
    expect(await screen.findByRole("dialog", { name: "MOS-1: Fix login" })).toBeTruthy();
  });

  it("opens a task's details on request, for a chat's ticket header", async () => {
    const task = boardTask("t1", { title: "Fix login" });
    const { client } = fakeBoardClient(() => [task]);
    render(<ProjectBoard client={client} onOpenChat={vi.fn()} detailsTaskId="t1" />);
    expect(await screen.findByRole("dialog", { name: "MOS-1: Fix login" })).toBeTruthy();
  });

  it("edits the ticket from the chat's header", async () => {
    const onStatusChange = vi.fn();
    const onUpdate = vi.fn();
    const onOpenDetails = vi.fn();
    render(<TicketHeader task={boardTask("t1", { labels: ["bug"] })} members={[]} onUpdate={onUpdate} onStatusChange={onStatusChange} onOpenDetails={onOpenDetails} />);
    expect(screen.getByRole("group", { name: "Ticket MOS-1" })).toBeTruthy();
    const header = screen.getByRole("group", { name: "Ticket MOS-1" });
    fireEvent.click(header.querySelector<HTMLElement>("button[aria-haspopup=listbox]")!);
    await screen.findByRole("listbox", { name: "Status" });
    fireEvent.click(screen.getAllByRole("option", { name: /In review/ })[0]!);
    expect(onStatusChange).toHaveBeenCalledWith("in_review");
    fireEvent.click(screen.getByRole("button", { name: "Remove label bug" }));
    expect(onUpdate).toHaveBeenCalledWith({ labels: [] });
    fireEvent.click(screen.getByRole("button", { name: /Details/ }));
    expect(onOpenDetails).toHaveBeenCalled();
  });

  it("loads a chat's ticket, saves edits and keeps the server copy after a lost race", async () => {
    let server = boardTask("t1", { chatId: "chat_a", revision: 3 });
    const fake = fakeBoardClient(() => [server]);
    fake.client.updateTask.mockImplementationOnce(async () => { server = { ...server, priority: "high", revision: 4 }; return server; });
    const { result } = renderHook(() => useChatTicket(fake.client, "chat_a"));
    await waitFor(() => expect(result.current.task?.id).toBe("t1"));

    await act(() => result.current.update({ priority: "high" }));
    expect(fake.client.updateTask).toHaveBeenCalledWith("t1", 3, { priority: "high" });
    expect(result.current.task?.priority).toBe("high");

    const theirs = { ...server, title: "Theirs", revision: 5 };
    fake.client.updateTask.mockRejectedValueOnce(new TaskConflictError(theirs));
    await act(() => result.current.update({ priority: "low" }));
    expect(result.current.task?.title).toBe("Theirs");
    expect(result.current.notice).toMatch(/Someone else changed/);
  });

  it("says a terminal could not start, not that a save failed", async () => {
    const fake = fakeBoardClient(() => [boardTask("t1", { chatId: "chat_a" })]);
    fake.client.startWork.mockRejectedValueOnce(new ProjectBoardRequestError("The session could not be started right now.", "task_session_unavailable"));
    const { result } = renderHook(() => useChatTicket(fake.client, "chat_a"));
    await waitFor(() => expect(result.current.task?.id).toBe("t1"));
    let started: unknown = "pending";
    await act(async () => { started = await result.current.startTerminal(); });
    expect(started).toBeNull();
    expect(result.current.notice).toBe("Couldn't start the terminal. Try again.");
  });

  it("has no ticket for a chat outside every board", async () => {
    const fake = fakeBoardClient(() => []);
    const { result } = renderHook(() => useChatTicket(fake.client, "chat_loose"));
    await waitFor(() => expect(fake.client.findTaskByChat).toHaveBeenCalledWith("chat_loose"));
    expect(result.current.task).toBeNull();
  });
});

describe("chat ticket review fixes", () => {
  // Fault detected: a slow lookup for the previous chat replaced the current chat's ticket.
  it("drops a late reply for a chat that is no longer shown", async () => {
    const a = boardTask("t1", { chatId: "chat_a", title: "Ticket A" });
    const b = boardTask("t2", { chatId: "chat_b", title: "Ticket B" });
    const fake = fakeBoardClient(() => [a, b]);
    let releaseA!: () => void;
    fake.client.findTaskByChat.mockImplementationOnce(() => new Promise((resolve) => { releaseA = () => resolve(a); }));
    const { result, rerender } = renderHook(({ chatId }) => useChatTicket(fake.client, chatId), { initialProps: { chatId: "chat_a" } });
    rerender({ chatId: "chat_b" });
    await waitFor(() => expect(result.current.task?.id).toBe("t2"));
    await act(async () => { releaseA(); await Promise.resolve(); });
    expect(result.current.task?.id).toBe("t2");
  });

  // Fault detected: Details for an archived chat's ticket opened the board without the task.
  it("opens details for a task the board list does not hold", async () => {
    const live = boardTask("t1", { title: "Live work" });
    const archived = boardTask("t2", { title: "Old work", archivedAt: "2026-11-10T00:00:00.000Z" });
    const fake = fakeBoardClient(() => [live]);
    fake.client.getTask.mockImplementation(async (id: string) => (id === "t2" ? archived : live));
    render(<ProjectBoard client={fake.client} onOpenChat={vi.fn()} detailsTaskId="t2" />);
    expect(await screen.findByRole("dialog", { name: "MOS-2: Old work" })).toBeTruthy();
  });

  // Fault detected: the unlisted task was loaded once, so saves kept editing a stale copy.
  it("reloads an unlisted task's details when the board reloads", async () => {
    const live = boardTask("t1", { title: "Live work" });
    let archived = boardTask("t2", { title: "Old work", archivedAt: "2026-11-10T00:00:00.000Z" });
    const fake = fakeBoardClient(() => [live]);
    fake.client.getTask.mockImplementation(async (id: string) => (id === "t2" ? archived : live));
    render(<ProjectBoard client={fake.client} onOpenChat={vi.fn()} detailsTaskId="t2" />);
    await screen.findByRole("dialog", { name: "MOS-2: Old work" });
    archived = { ...archived, title: "Renamed elsewhere", revision: 2 };
    act(() => fake.emit({ type: "task.updated", taskId: "t2", revision: 2 }));
    expect(await screen.findByRole("dialog", { name: "MOS-2: Renamed elsewhere" })).toBeTruthy();
  });
});

it("keeps the newer ticket when two status saves reply out of order", async () => {
  const fake = fakeBoardClient(() => [boardTask("t1", { chatId: "chat_a", revision: 1 })]);
  const first = deferred<ReturnType<typeof boardTask>>();
  fake.client.moveTask.mockReturnValueOnce(first.promise).mockResolvedValueOnce(boardTask("t1", { chatId: "chat_a", status: "done", revision: 3 }));
  const { result } = renderHook(() => useChatTicket(fake.client, "chat_a"));
  await waitFor(() => expect(result.current.task?.id).toBe("t1"));
  let pending!: Promise<void>;
  act(() => { pending = result.current.setStatus("in_progress"); });
  await act(() => result.current.setStatus("done"));
  await act(async () => { first.resolve(boardTask("t1", { chatId: "chat_a", status: "in_progress", revision: 2 })); await pending; });
  expect(result.current.task).toMatchObject({ status: "done", revision: 3 });
});
