// @vitest-environment jsdom
import React from "react";
import "@testing-library/jest-dom/vitest";
import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { DEFAULT_SIDEBAR_CONFIG } from "../../packages/ui/src/studio/model/sidebar-config";
import { buildStudioSidebarV1, STUDIO_SIDEBAR_ALL } from "../../packages/ui/src/studio/model/sidebar-v1";
import { StudioSidebar } from "../../packages/ui/src/studio/shell/StudioSidebar";

afterEach(cleanup);

it("uses separate scope actions and keeps keyboard focus through collapse and resize", () => {
  const local = { id: "local", label: "Laptop", kind: "local", connection: "connected", projects: [] } as const;
  const model = buildStudioSidebarV1(DEFAULT_SIDEBAR_CONFIG, {
    computers: [{ ...local, terminals: [], spaces: [{ id: "focus", name: "Factory" }] }], now: 0,
  }, STUDIO_SIDEBAR_ALL);
  const onSelect = vi.fn();
  const onOpenScope = vi.fn();
  const onPinScope = vi.fn();
  const onSplitChange = vi.fn();
  render(<StudioSidebar
    computers={[local]} rows={model.rows} signedIn selection="all" onSelect={vi.fn()} onOpen={vi.fn()}
    search="" onSearch={vi.fn()} onToggle={vi.fn()} split={0.8} onSplitChange={onSplitChange}
    v1={{ model, selection: STUDIO_SIDEBAR_ALL, onSelect, onPinScope }} onOpenScope={onOpenScope}
  />);
  const scopes = within(screen.getByRole("region", { name: "Sidebar scopes" }));
  const all = scopes.getByRole("button", { name: "All" });
  const laptop = scopes.getByRole("button", { name: "Laptop" });
  all.focus();
  fireEvent.keyDown(all, { key: "ArrowDown" });
  expect(laptop).toHaveFocus();
  expect(onSelect).not.toHaveBeenCalled();
  fireEvent.click(scopes.getByRole("button", { name: "Pin Laptop" }));
  fireEvent.click(scopes.getByRole("button", { name: "Open Laptop in tab" }));
  expect(onPinScope).toHaveBeenCalledExactlyOnceWith({ kind: "computer", id: "local" }, true);
  expect(onOpenScope).toHaveBeenCalledExactlyOnceWith({ kind: "computer", id: "local" });
  expect(onSelect).not.toHaveBeenCalled();
  const space = scopes.getByRole("button", { name: "Factory" });
  space.focus();
  fireEvent.keyDown(space, { key: "ArrowLeft" });
  expect(laptop).toHaveFocus();
  fireEvent.keyDown(laptop, { key: "ArrowLeft" });
  expect(laptop).toHaveFocus();
  expect(scopes.queryByRole("button", { name: "Factory" })).toBeNull();
  const separator = screen.getByRole("separator", { name: "Resize scopes pane" });
  separator.focus();
  fireEvent.keyDown(separator, { key: "ArrowDown" });
  expect(onSplitChange).toHaveBeenLastCalledWith(0.8);
  expect(separator).toHaveFocus();
});
