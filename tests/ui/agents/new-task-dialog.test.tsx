// @vitest-environment gateway-renderer
import React from "react";
import "@testing-library/jest-dom/vitest";
import { describe, expect, it, vi } from "vitest";
import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { NewTaskDialog, taskName } from "../../../packages/ui/src/agents/NewTaskDialog";
import { createAgentsClient, type AgentsClient } from "../../../packages/ui/src/agents/agents-client";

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

  it("reports an unavailable project list and retries on the chosen computer without losing the draft", async () => {
    const loadProjects = vi.fn().mockRejectedValueOnce(new Error("network")).mockResolvedValueOnce(["release"]);
    const spawn = vi.fn();
    render(<NewTaskDialog open onClose={vi.fn()} onStarted={vi.fn()} initialComputerId="build"
      computers={[{ computerId: "build", name: "Build", client: { spawn } as unknown as AgentsClient, running: 0 }]}
      loadProjects={loadProjects} />);
    const draft = screen.getByLabelText("Describe the task");
    fireEvent.change(draft, { target: { value: "Prepare release notes" } });
    expect(await screen.findByText("Projects unavailable")).toBeVisible();
    expect(screen.queryByText("home folder")).toBeNull();
    fireEvent.keyDown(draft, { key: "Enter", ctrlKey: true });
    expect(spawn).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole("button", { name: "Retry projects" }));
    await screen.findByText("1 on this computer");
    expect(loadProjects.mock.calls.map(([id]) => id)).toEqual(["build", "build"]);
    expect(draft).toHaveValue("Prepare release notes");
    expect(screen.getByTestId("new-task-submit")).toBeEnabled();
  });

  it("provides one agent tab stop and moves the choice and focus together with arrow keys", async () => {
    render(<NewTaskDialog open onClose={vi.fn()} onStarted={vi.fn()} initialComputerId="build"
      computers={[{ computerId: "build", name: "Build", client: {} as AgentsClient, running: 0 }]}
      loadProjects={async () => []} />);
    await screen.findByText("home folder");
    const radios = screen.getAllByRole("radio");
    const claude = screen.getByRole("radio", { name: "Claude" });
    const hermes = screen.getByRole("radio", { name: "Hermes" });
    expect(radios.filter(radio => radio.tabIndex === 0)).toEqual([claude]);
    claude.focus();
    fireEvent.keyDown(claude, { key: "ArrowLeft" });
    expect(hermes).toHaveFocus();
    expect(hermes).toBeChecked();
    expect(radios.filter(radio => radio.tabIndex === 0)).toEqual([hermes]);
    fireEvent.keyDown(hermes, { key: "ArrowDown" });
    expect(claude).toHaveFocus();
    expect(claude).toBeChecked();
  });

  it("keeps an open task on its chosen computer when inventory removes it", async () => {
    const spawn = vi.fn();
    const primary = { computerId: "main", name: "Main computer", client: { spawn } as unknown as AgentsClient, running: 0 };
    const build = { ...primary, computerId: "build", name: "Build server" };
    const props = { open: true, onClose: vi.fn(), onStarted: vi.fn(), loadProjects: async () => [] };
    const view = render(<NewTaskDialog {...props} computers={[primary, build]} initialComputerId="build" />);
    fireEvent.change(screen.getByLabelText("Describe the task"), { target: { value: "Review this project" } });
    view.rerender(<NewTaskDialog {...props} computers={[primary]} initialComputerId="main" />);
    expect(screen.getByTestId("new-task-submit")).toBeDisabled();
    fireEvent.keyDown(screen.getByLabelText("Describe the task"), { key: "Enter", ctrlKey: true });
    expect(spawn).not.toHaveBeenCalled();
    expect(screen.getByLabelText("Describe the task")).toHaveValue("Review this project");
  });

  it("requires a fresh project selection after switching computers with equal project IDs", async () => {
    const spawn = vi.fn().mockResolvedValue({ node: { id: "n1" } });
    const client = { spawn } as unknown as AgentsClient;
    let finish!: (projects: string[]) => void;
    const pending = new Promise<string[]>((resolve) => { finish = resolve; });
    render(<NewTaskDialog open onClose={vi.fn()} onStarted={vi.fn()} initialComputerId="main"
      computers={[{ computerId: "main", name: "Main", client, running: 0 }, { computerId: "build", name: "Build", client, running: 0 }]}
      loadProjects={async id => id === "main" ? ["shared"] : pending} />);
    fireEvent.change(screen.getByLabelText("Describe the task"), { target: { value: "Check notes" } });
    await screen.findByText("1 on this computer");
    fireEvent.keyDown(screen.getByRole("button", { name: /No project/ }), { key: "ArrowDown" });
    fireEvent.click(await screen.findByRole("menuitem", { name: "shared" }));
    // Radix only opens the next menu once the previous one has closed.
    await waitFor(() => expect(screen.queryByRole("menu")).toBeNull());
    fireEvent.keyDown(screen.getByRole("button", { name: /^Main/ }), { key: "ArrowDown" });
    fireEvent.click(await screen.findByRole("menuitem", { name: "Build" }));
    expect(screen.queryByText("@shared")).toBeNull();
    expect(screen.getByTestId("new-task-submit")).toBeDisabled();
    fireEvent.keyDown(screen.getByLabelText("Describe the task"), { key: "Enter", ctrlKey: true });
    expect(spawn).not.toHaveBeenCalled();
    await act(async () => finish(["shared"]));
    expect(screen.getByRole("button", { name: /No project/ })).toBeEnabled();
    await act(async () => { fireEvent.click(screen.getByTestId("new-task-submit")); });
    expect(spawn).toHaveBeenCalledOnce();
    expect(spawn.mock.calls[0]![0]).not.toHaveProperty("projectId");
  });

  it("starts the task with the chosen agent, computer and project, and keeps the text when it fails", async () => {
    const node = { id: "n1", workspaceId: "w", tabId: "t", focus: false } as never;
    const projectId = "proj_Matrix-OS";
    const mainSpawn = vi.fn();
    const buildSpawn = vi.fn().mockRejectedValueOnce(new Error("boom")).mockResolvedValueOnce({ node, replayed: false });
    const client = (spawn: unknown) => ({ spawn } as unknown as AgentsClient);
    const started = vi.fn();
    const close = vi.fn();
    render(<NewTaskDialog open onClose={close} initialComputerId="main" onStarted={started}
      loadProjects={async (id) => (id === "build" ? [projectId, "invalid/project"] : [])}
      computers={[{ computerId: "main", name: "Main computer", client: client(mainSpawn), running: 2 }, { computerId: "build", name: "build-server", client: client(buildSpawn), running: 3 }]} />);
    fireEvent.change(screen.getByLabelText("Describe the task"), { target: { value: "Fix the flaky reconnect test" } });
    fireEvent.keyDown(screen.getByRole("button", { name: /Main computer/ }), { key: "ArrowDown" });
    fireEvent.click(await screen.findByRole("menuitem", { name: "build-server" }));
    await screen.findByText("1 on this computer");
    fireEvent.keyDown(screen.getByRole("button", { name: /No project/ }), { key: "ArrowDown" });
    const project = await screen.findByRole("menuitem", { name: projectId });
    fireEvent.keyDown(project, { key: "Enter" });
    fireEvent.click(screen.getByRole("radio", { name: "Codex" }));
    expect(screen.getByText(`Starts Codex on build-server in ${projectId}`)).toBeVisible();
    await act(async () => { fireEvent.click(screen.getByTestId("new-task-submit")); });
    expect(await screen.findByRole("alert")).toHaveTextContent("Couldn't start the task");
    expect(screen.getByLabelText("Describe the task")).toHaveValue("Fix the flaky reconnect test");
    expect(close).not.toHaveBeenCalled();
    await act(async () => { fireEvent.keyDown(screen.getByLabelText("Describe the task"), { key: "Enter", ctrlKey: true }); });
    expect(mainSpawn).not.toHaveBeenCalled();
    const [first, second] = buildSpawn.mock.calls.map(([request]) => request);
    expect(second).toMatchObject({ harness: "codex", name: "fix-flaky-reconnect-test", task: "Fix the flaky reconnect test", projectId, background: true, target: "tab" });
    // A retry after a failure reuses the request id, so a lost answer can't start the task twice.
    expect(second.clientRequestId).toBe(first.clientRequestId);
    expect(started).toHaveBeenCalledWith(node, "build");
    expect(close).toHaveBeenCalled();
  });

  it("displays the selected computer’s project name and launches with its canonical ID", async () => {
    const projectId = "proj_Matrix-OS";
    const request = vi.fn(async () => Response.json({ projects: [{ id: projectId, name: "Matrix OS" }] }));
    const client = createAgentsClient({ request, socketUrl: () => "" });
    const spawn = vi.spyOn(client, "spawn").mockResolvedValue({ node: { id: "n1" } as never, replayed: false });
    render(<NewTaskDialog open onClose={vi.fn()} onStarted={vi.fn()} initialComputerId="build"
      computers={[{ computerId: "build", name: "Build server", client, running: 0 }]}
      loadProjects={async () => [projectId]} />);
    fireEvent.change(screen.getByLabelText("Describe the task"), { target: { value: "Check the release notes" } });
    await screen.findByText("1 on this computer");
    fireEvent.keyDown(screen.getByRole("button", { name: /No project/ }), { key: "ArrowDown" });
    fireEvent.click(await screen.findByRole("menuitem", { name: "Matrix OS" }));
    expect(screen.getByText("@Matrix OS")).toBeVisible();
    expect(screen.getByText("Starts Claude on Build server in Matrix OS")).toBeVisible();
    expect(request).toHaveBeenCalledWith("/api/workspace/projects", expect.objectContaining({ method: "GET" }));
    await act(async () => { fireEvent.click(screen.getByTestId("new-task-submit")); });
    expect(spawn).toHaveBeenCalledWith(expect.objectContaining({ projectId }));
  });

  it("uses a new request ID when the owner edits a task after a failed start", async () => {
    const spawn = vi.fn().mockRejectedValueOnce(new Error("response lost")).mockResolvedValueOnce({ node: { id: "n2" } });
    render(<NewTaskDialog open onClose={vi.fn()} onStarted={vi.fn()} initialComputerId="main"
      computers={[{ computerId: "main", name: "Main", client: { spawn } as unknown as AgentsClient, running: 0 }]}
      loadProjects={async () => []} />);
    await screen.findByText("home folder");
    const text = screen.getByLabelText("Describe the task");
    fireEvent.change(text, { target: { value: "Review this project" } });
    await act(async () => { fireEvent.click(screen.getByTestId("new-task-submit")); });
    await screen.findByRole("alert");
    fireEvent.change(text, { target: { value: "Review a different task" } });
    await act(async () => { fireEvent.click(screen.getByTestId("new-task-submit")); });
    expect(spawn).toHaveBeenCalledTimes(2);
    expect(spawn.mock.calls[0]![0].clientRequestId).not.toBe(spawn.mock.calls[1]![0].clientRequestId);
  });
});
