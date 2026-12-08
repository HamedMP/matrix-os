import { expect, it, vi } from "vitest";
import { chatMenuItems } from "../../../packages/ui/src/chat/chat-menu-items.js";

const all = {
  pinned: false, onRename: vi.fn(), onPin: vi.fn(), moveItems: [{ label: "matrix-os", onSelect: vi.fn() }],
  onFork: vi.fn(), onShare: vi.fn(), onArchive: vi.fn(), onDelete: vi.fn(),
};

// Fault: the row or header menu drifts from the Figma order (L10.1, L12.3) or shows an unavailable action.
it("builds the L10.1 row order and the L12.3 header order", () => {
  expect(chatMenuItems("row", all).map((item) => item.label)).toEqual(["Rename", "Pin", "Move to project", "Fork", "Share…", "Archive", "Delete"]);
  expect(chatMenuItems("header", { ...all, rememberChat: { on: true, onToggle: vi.fn() } }).map((item) => item.label))
    .toEqual(["Rename", "Pin", "Remember this chat · On", "Share…", "Archive", "Delete"]);
});

it("hides Fork, Share… and Remember when their capability is absent, and keeps read state after the place group", () => {
  const { onFork: _fork, onShare: _share, ...rest } = all;
  const labels = chatMenuItems("row", { ...rest, pinned: true, onToggleRead: vi.fn(), readLabel: "Mark as unread" }).map((item) => item.label);
  expect(labels).toEqual(["Rename", "Unpin", "Move to project", "Mark as unread", "Archive", "Delete"]);
  expect(chatMenuItems("header", rest).map((item) => item.label)).not.toContain("Remember this chat · On");
});

it("blocks moving, archiving and deleting during a run, and puts Delete last as a danger item", () => {
  const items = chatMenuItems("row", { ...all, busy: true });
  expect(items.filter((item) => item.disabled).map((item) => item.label)).toEqual(["Move to project", "Archive", "Delete"]);
  expect(items.at(-1)).toMatchObject({ label: "Delete", danger: true });
});
