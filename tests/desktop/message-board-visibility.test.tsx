// @vitest-environment jsdom

import React from "react";
import { cleanup, render } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import DesktopSurfaceFrame from "@desktop/renderer/src/features/desktop-shell/DesktopSurfaceFrame";

const panes = vi.hoisted(() => [] as Array<{ kind: string; visible: boolean | undefined }>);
vi.mock("@desktop/renderer/src/features/mission-control/TabContent", () => ({
  TabPane: ({ tab, visible }: { tab: { kind: string }; visible?: boolean }) => { panes.push({ kind: tab.kind, visible }); return null; },
  TabErrorBoundary: ({ children }: { children: React.ReactNode }) => children,
}));

afterEach(() => { cleanup(); panes.length = 0; });

// Fault detected (review): Show Desktop moved the Message Board offscreen but still reported it visible,
// so replies arriving then were marked read although nobody could see them.
it("reports a Message Board window moved away by Show Desktop as not visible", () => {
  render(<DesktopSurfaceFrame
    tab={{ id: "board", kind: "message-board", title: "Message Board", closable: true }}
    surface={{ tabId: "board", mode: "window", bounds: { x: 100, y: 80, width: 800, height: 600 }, zIndex: 1 }}
    active tabWorkspaceActive={false} presentation="desktop" overlayOpen={false} desktopHiddenSurfaceIds={["board"]}
    onClose={vi.fn()} onMinimize={vi.fn()} onMaximize={vi.fn()} onBoundsChange={vi.fn()} onFocus={vi.fn()} />);
  expect(panes.at(-1)).toEqual({ kind: "message-board", visible: false });
});
