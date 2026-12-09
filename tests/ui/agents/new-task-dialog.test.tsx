// @vitest-environment gateway-renderer
import React from "react";
import "@testing-library/jest-dom/vitest";
import { describe, expect, it, vi } from "vitest";
import { act, fireEvent, render, screen } from "@testing-library/react";
import { NewTaskDialog, taskName } from "../../../packages/ui/src/agents/NewTaskDialog";
import type { AgentsClient } from "../../../packages/ui/src/agents/agents-client";

HTMLDialogElement.prototype.showModal ??= function showModal(this: HTMLDialogElement) { this.setAttribute("open", ""); };
HTMLDialogElement.prototype.close ??= function close(this: HTMLDialogElement) { this.removeAttribute("open"); };

// Outcome: Agents → New agent starts a described task with the chosen agent on the chosen computer
// and project (Figma 5.3). Faults detected: the task text or agent not reaching the spawn request,
// the wrong computer's gateway being called, or a failed start closing the dialog and losing the text.
describe("New task dialog (5.3)", () => {
  it("names the agent from the task's words", () => {
    expect(taskName("Add a dark-mode toggle to Settings → Appearance.")).toBe("dark-mode-toggle-settings-appearance");
    expect(taskName("!!")).toBe("task");
  });

  it("starts the task with the chosen agent, computer and project, and keeps the text when it fails", async () => {
    const node = { id: "n1", workspaceId: "w", tabId: "t", focus: false } as never;
    const mainSpawn = vi.fn();
    const buildSpawn = vi.fn().mockRejectedValueOnce(new Error("boom")).mockResolvedValueOnce({ node, replayed: false });
    const client = (spawn: unknown) => ({ spawn } as unknown as AgentsClient);
    const started = vi.fn();
    const close = vi.fn();
    render(<NewTaskDialog open onClose={close} initialComputerId="main" onStarted={started}
      loadProjects={async (id) => (id === "build" ? ["matrix-os"] : [])}
      computers={[{ computerId: "main", name: "Main computer", client: client(mainSpawn), running: 2 }, { computerId: "build", name: "build-server", client: client(buildSpawn), running: 3 }]} />);
    fireEvent.change(screen.getByLabelText("Describe the task"), { target: { value: "Fix the flaky reconnect test" } });
    fireEvent.keyDown(screen.getByRole("button", { name: /Main computer/ }), { key: "ArrowDown" });
    fireEvent.click(await screen.findByRole("menuitem", { name: "build-server" }));
    await screen.findByText("1 on this computer");
    fireEvent.keyDown(screen.getByRole("button", { name: /No project/ }), { key: "ArrowDown" });
    const project = await screen.findByRole("menuitem", { name: "matrix-os" });
    fireEvent.keyDown(project, { key: "Enter" });
    fireEvent.click(screen.getByRole("radio", { name: "Codex" }));
    expect(screen.getByText("Starts Codex on build-server in matrix-os")).toBeVisible();
    await act(async () => { fireEvent.click(screen.getByTestId("new-task-submit")); });
    expect(await screen.findByRole("alert")).toHaveTextContent("Couldn't start the task");
    expect(screen.getByLabelText("Describe the task")).toHaveValue("Fix the flaky reconnect test");
    expect(close).not.toHaveBeenCalled();
    await act(async () => { fireEvent.keyDown(screen.getByLabelText("Describe the task"), { key: "Enter", ctrlKey: true }); });
    expect(mainSpawn).not.toHaveBeenCalled();
    const [first, second] = buildSpawn.mock.calls.map(([request]) => request);
    expect(second).toMatchObject({ harness: "codex", name: "fix-flaky-reconnect-test", task: "Fix the flaky reconnect test", projectId: "matrix-os", background: true, target: "tab" });
    // A retry after a failure reuses the request id, so a lost answer can't start the task twice.
    expect(second.clientRequestId).toBe(first.clientRequestId);
    expect(started).toHaveBeenCalledWith(node, "build");
    expect(close).toHaveBeenCalled();
  });
});
