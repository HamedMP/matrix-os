// @vitest-environment jsdom
import React from "react";
import "@testing-library/jest-dom/vitest";
import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import type { CanonicalChatQueuedTurn } from "@matrix-os/contracts";
import { QueuedTurnsPanel } from "@matrix-os/ui";

// Figma 5.12 `3067:22142` queued rows: at rest a row is the drag handle, the label, Steer now and ×. Edit is a direct
// pencil button before Steer now, shown on row hover and on keyboard focus within the row; there is no ⋯ menu.

afterEach(cleanup);

const turn = (id: string, text: string, position: number) => ({
  id, chatId: "chat_1", clientRequestId: `req_${id}`, position, parts: [{ type: "text", text }],
  selection: { instanceId: "codex_fixture", model: "gpt-5.6-sol" }, interactionMode: "default", permissionMode: "supervised",
  createdAt: "2026-12-10T01:00:00.000Z", updatedAt: "2026-12-10T01:00:00.000Z",
}) as unknown as CanonicalChatQueuedTurn;

function renderPanel(onEdit = vi.fn()) {
  render(<QueuedTurnsPanel turns={[turn("q1", "Also update the docs page", 1), turn("q2", "Then run the e2e shell suite", 2)]}
    canSteer onSteer={vi.fn()} onCancel={vi.fn()} onEdit={onEdit} onReorder={vi.fn()} />);
  return onEdit;
}

const row = (label: string) => screen.getByText(label).closest("li")!;

// Fault: the row kept a ⋯ menu whose only item was Edit, unlike Figma's row.
it("has no More actions menu", () => {
  renderPanel();
  expect(screen.queryByRole("button", { name: /More actions/ })).toBeNull();
});

// Fault: Edit was one menu level away, or did not reach the host's edit flow.
it("offers Edit as a direct pencil button before Steer now that calls onEdit", () => {
  const onEdit = renderPanel();
  const buttons = within(row("Also update the docs page")).getAllByRole("button");
  expect(buttons.map((button) => button.getAttribute("aria-label"))).toEqual([
    "Reorder Also update the docs page", "Edit queued message", "Steer Also update the docs page", "Cancel Also update the docs page",
  ]);
  fireEvent.click(within(row("Also update the docs page")).getByRole("button", { name: "Edit queued message" }));
  expect(onEdit).toHaveBeenCalledExactlyOnceWith("q1");
});

// Fault: Edit showed at rest (the row no longer matched Figma) or could not be reached by keyboard.
it("hides Edit at rest and reveals it on row hover or keyboard focus within the row", () => {
  renderPanel();
  const edit = within(row("Then run the e2e shell suite")).getByRole("button", { name: "Edit queued message" });
  expect(edit).toHaveAttribute("data-reveal", "hover-or-focus");
  expect(edit.className).toContain("opacity-0");
  expect(edit.className).toContain("group-hover/queue-row:opacity-100");
  expect(edit.className).toContain("group-focus-within/queue-row:opacity-100");
  expect(row("Then run the e2e shell suite").className).toContain("group/queue-row");
  expect(edit.tabIndex).toBe(0);
  edit.focus();
  expect(edit).toHaveFocus();
});

// Fault: an edited turn (references kept ahead of its text) was labelled by its reference, not its text.
it("labels a turn by its text even when a reference comes first", () => {
  const edited = { ...turn("q1", "ignored", 1), parts: [{ type: "resource_reference", resource: { kind: "file", id: "file_notes", label: "notes.md" } }, { type: "text", text: "Rewritten request" }] } as unknown as CanonicalChatQueuedTurn;
  render(<QueuedTurnsPanel turns={[edited]} canSteer onSteer={vi.fn()} onCancel={vi.fn()} />);
  expect(screen.getByText("Rewritten request")).toBeInTheDocument();
  expect(screen.queryByText("notes.md")).toBeNull();
});

it("leaves Edit out for a host without an edit flow, keeping handle-less rows to label, Steer now and ×", () => {
  render(<QueuedTurnsPanel turns={[turn("q1", "Also update the docs page", 1)]} canSteer canEdit={false} onSteer={vi.fn()} onCancel={vi.fn()} />);
  expect(within(row("Also update the docs page")).getAllByRole("button").map((button) => button.getAttribute("aria-label")))
    .toEqual(["Steer Also update the docs page", "Cancel Also update the docs page"]);
});
