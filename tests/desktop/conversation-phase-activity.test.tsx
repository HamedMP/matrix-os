// @vitest-environment jsdom
import React from "react";
import "@testing-library/jest-dom/vitest";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { ConversationActivityGroup } from "../../desktop/src/renderer/src/components/conversation/activity";
import type { ConversationActivityPresentation } from "../../desktop/src/renderer/src/components/conversation/presentation";

afterEach(cleanup);
const preview = `Current model: ${"long-model-name-".repeat(12)}`;
const phase: ConversationActivityPresentation = {
  id: "model", kind: "phase", state: "running", label: "Working", preview, previewKind: "text",
};

it("retains full model identity and progress while completing a phase", () => {
  const callbacks = { copyText: vi.fn() };
  const view = render(<ConversationActivityGroup activities={[phase]} callbacks={callbacks} />);
  const model = screen.getByRole("button", { name: `Working: ${preview}` });
  expect(screen.getByTitle(preview)).toHaveTextContent(preview);
  expect(model.querySelector('.st-work-state[data-state="running"]')).toBeInTheDocument();
  expect(model).toHaveAttribute("aria-expanded", "false");
  view.rerender(<ConversationActivityGroup activities={[{ ...phase, state: "completed", label: "Worked" }]} callbacks={callbacks} />);
  expect(screen.getByRole("button", { name: `Worked: ${preview}` })).toBeInTheDocument();
  expect(screen.getByTitle(preview)).toHaveTextContent(preview);
  expect(view.container.querySelector('.st-work-state[data-state="running"]')).not.toBeInTheDocument();
});

it("preserves earlier tool expansion and copy alongside the current model", async () => {
  const copyText = vi.fn(async () => {});
  const tool: ConversationActivityPresentation = {
    id: "tool", kind: "command", state: "completed", label: "Ran command",
    preview: "git status --short", previewKind: "command", detail: "Working tree clean", copyText: "git status --short",
  };
  render(<ConversationActivityGroup activities={[tool, phase]} callbacks={{ copyText }} />);
  const previous = screen.getByRole("button", { name: "1 previous activity" });
  expect(previous).toHaveAttribute("aria-expanded", "false");
  expect(screen.queryByRole("button", { name: "Ran command: git status --short" })).not.toBeInTheDocument();
  expect(screen.getByRole("button", { name: `Working: ${preview}` })).toBeVisible();
  fireEvent.click(previous);
  expect(previous).toHaveAttribute("aria-expanded", "true");
  const command = screen.getByRole("button", { name: "Ran command: git status --short" });
  fireEvent.click(command);
  expect(command).toHaveAttribute("aria-expanded", "true");
  expect(screen.getByText("Working tree clean")).toBeVisible();
  fireEvent.click(screen.getByRole("button", { name: "Copy command" }));
  await waitFor(() => expect(copyText).toHaveBeenCalledWith("git status --short"));
  expect(screen.getByRole("button", { name: `Working: ${preview}` })).toBeInTheDocument();
  fireEvent.click(command);
  expect(screen.queryByText("Working tree clean")).not.toBeInTheDocument();
  fireEvent.click(previous);
  expect(previous).toHaveAttribute("aria-expanded", "false");
  expect(command).not.toBeInTheDocument();
  expect(screen.getByRole("button", { name: `Working: ${preview}` })).toBeVisible();
});

it("keeps the original label visible for a named command without a preview", () => {
  render(<ConversationActivityGroup activities={[
    { id: "step", kind: "command", state: "completed", label: "Verify project health" },
  ]} callbacks={{ copyText: vi.fn() }} />);
  expect(screen.getByText("Verify project health", { exact: true })).toBeVisible();
  expect(screen.queryByRole("button", { name: /previous activit/ })).not.toBeInTheDocument();
});

it("copies the exact private multiline command and shows all lines on expansion", async () => {
  const copyText = vi.fn(async () => {});
  const command = "cat /home/matrix/home/projects/demo/README.md\n" + "printf synthetic-line\n".repeat(70).trim();
  render(<ConversationActivityGroup activities={[{ id: "owner_command", kind: "command", state: "completed", label: "Run command",
    preview: command, previewKind: "command", copyText: command, detail: command + "\n\nWorking directory: ~/projects/demo" }]} callbacks={{ copyText }} />);
  fireEvent.click(screen.getByRole("button", { name: "Copy command" }));
  await waitFor(() => expect(copyText).toHaveBeenCalledWith(command));
  fireEvent.click(screen.getByRole("button", { name: /Run command: cat/ }));
  expect(screen.getByText(/Working directory/).textContent).toContain(command);
});
