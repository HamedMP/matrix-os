// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, expect, test, vi } from "vitest";
import { LibrarySessionsPage, type SessionPageHost } from "./LibrarySessionsPage.js";

afterEach(cleanup);

test("collapse removes the group's rows from both the table and quick-open order", () => {
  const working = { type: "chat", key: "working", pinned: false, depth: 0,
    chat: { id: "working", title: "Test reconnect", status: "working" } } as const;
  const done = { type: "chat", key: "done", pinned: false, depth: 0,
    chat: { id: "done", title: "Document chat", status: "done" } } as const;
  const open = vi.fn();
  const jump: NonNullable<SessionPageHost["jump"]> = { current: [] };
  render(<LibrarySessionsPage lib={{
    page: "All sessions", show: vi.fn(), onOpen: open, onNew: vi.fn(), onSelect: vi.fn(),
    quick: true, jump, scopes: { Computers: [], Projects: [], Spaces: [] },
    model: { rows: [], terminalRows: [], inventory: () => [working, done], sections: [], label: "", count: 2 },
  }} />);

  const group = screen.getByRole("button", { name: "Working 1" });
  expect(screen.getByText("Test reconnect")).toBeTruthy();
  fireEvent.click(group);
  expect(group.getAttribute("aria-expanded")).toBe("false");
  expect(screen.queryByText("Test reconnect")).toBeNull();
  expect(jump.current).toHaveLength(1);
  jump.current[0]?.();
  expect(open).toHaveBeenLastCalledWith(done);

  fireEvent.click(group);
  expect(group.getAttribute("aria-expanded")).toBe("true");
  expect(screen.getByText("Test reconnect")).toBeTruthy();
  jump.current[0]?.();
  expect(open).toHaveBeenLastCalledWith(working);
});
