// @vitest-environment jsdom
import React from "react";
import { act, cleanup, fireEvent, render, renderHook, screen } from "@testing-library/react";
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { NewTaskDialog } from "../../packages/ui/src/project-board/BoardDialogs";
import { TASK_LIMITS } from "../../packages/ui/src/project-board/types";
import { useProjectBoard } from "../../packages/ui/src/project-board/use-project-board";
import { boardTask, fakeBoardClient } from "./project-board-fake-client";

beforeAll(() => {
  // jsdom has no modal dialog support.
  HTMLDialogElement.prototype.showModal ??= function showModal(this: HTMLDialogElement) { this.open = true; };
  HTMLDialogElement.prototype.close ??= function close(this: HTMLDialogElement) { this.open = false; };
});
afterEach(cleanup);

describe("NewTaskDialog", () => {
  it("keeps the fields read-only while the task is being created, so nothing typed after Create is lost", async () => {
    let finish: (created: boolean) => void = () => {};
    const onCreate = vi.fn(() => new Promise<boolean>((resolve) => { finish = resolve; }));
    render(<NewTaskDialog open onClose={vi.fn()} members={[]} labels={[]} onCreate={onCreate} />);
    const title = screen.getByRole("textbox", { name: "Title" }) as HTMLInputElement;
    const description = screen.getByRole("textbox", { name: "Description" }) as HTMLTextAreaElement;
    fireEvent.change(title, { target: { value: "Ship it" } });
    await act(async () => { fireEvent.click(screen.getByRole("button", { name: "Create task" })); });
    expect(onCreate).toHaveBeenCalledTimes(1);
    expect(title.readOnly).toBe(true);
    expect(description.readOnly).toBe(true);
    await act(async () => { finish(false); });
    expect(title.readOnly).toBe(false);
  });
});

describe("useProjectBoard createTask", () => {
  it("retries a failed create under the same request id, so a lost reply cannot make a second task", async () => {
    const { client } = fakeBoardClient(() => []);
    client.createTask.mockRejectedValueOnce(new Error("network")).mockResolvedValueOnce(boardTask("t1"));
    const { result } = renderHook(() => useProjectBoard(client));
    await act(async () => { await result.current.createTask({ title: "Ship it" }); });
    await act(async () => { await result.current.createTask({ title: "Ship it" }); });
    await act(async () => { await result.current.createTask({ title: "Ship it" }); });
    const ids = client.createTask.mock.calls.map(([input]) => (input as { clientRequestId: string }).clientRequestId);
    expect(ids[1]).toBe(ids[0]);
    expect(ids[2]).not.toBe(ids[1]);
  });

  it("caps new titles at the length the server accepts for a chat title", () => {
    render(<NewTaskDialog open onClose={vi.fn()} members={[]} labels={[]} onCreate={vi.fn()} />);
    expect((screen.getByRole("textbox", { name: "Title" }) as HTMLInputElement).maxLength).toBe(TASK_LIMITS.chatTitle);
  });
});
