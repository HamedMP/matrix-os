// @vitest-environment jsdom
// Outcome: "Open in tab" (row menu, popover, studio.openComputer) opens one Electron tab per computer
// that renders the computer surface. Faults detected: the computer surface not registered, a second tab
// for the same computer, the row menu missing Open in tab.
import React from "react";
import "@testing-library/jest-dom/vitest";
import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.hoisted(() => { vi.stubEnv("VITE_MATRIX_FLAGS", "studio_v2,studio_v2_shell"); });

vi.mock("@desktop/renderer/src/lib/operator", () => ({ invoke: vi.fn(async () => ({ value: null })), onEvent: vi.fn(() => () => {}) }));

import { buildRowMenu, openComputer, sidebarRowMenus } from "@matrix-os/ui/studio";
import { useTabs } from "@desktop/renderer/src/stores/tabs";
import { bindDesktopStudioHost } from "@desktop/renderer/src/features/studio/desktop-studio-host";
import { registerDesktopStudioBuiltins } from "@desktop/renderer/src/features/studio/desktop-studio-builtins";
import { StudioSurfacePane } from "@desktop/renderer/src/features/studio/StudioSurfacePane";
import { useDesktopStudioGate } from "@desktop/renderer/src/features/studio/use-desktop-studio-flags";

let unbind = () => undefined as void;
beforeEach(() => {
  useTabs.setState({ tabs: [], activeTabId: null });
  useDesktopStudioGate.setState({ shell: true });
  registerDesktopStudioBuiltins();
  unbind = bindDesktopStudioHost();
});
afterEach(() => { unbind(); cleanup(); });

describe("Electron computer tab", () => {
  it("openComputer opens one tab per computer, rendered by the computer surface", () => {
    openComputer("computer:kiki", "kiki-staging");
    openComputer("computer:kiki", "kiki-staging");
    const tabs = useTabs.getState().tabs;
    expect(tabs).toHaveLength(1);
    expect(tabs[0]).toMatchObject({ kind: "studio", title: "kiki-staging", studioRef: { kind: "computer", computerId: "computer:kiki" } });
    render(<StudioSurfacePane tabId={tabs[0]!.id} studioRef={tabs[0]!.studioRef!} active />);
    expect(screen.getByText("This computer was removed")).toBeInTheDocument();
  });

  it("computer rows get Open in tab first and Reconnect", () => {
    const sections = buildRowMenu({ rowKind: "computer", id: "computer:kiki", computerId: "computer:kiki" }, sidebarRowMenus.list(), () => true);
    expect(sections[0]!.items[0]!.label).toBe("Open in tab");
    expect(sections.flatMap((s) => s.items.map((i) => i.label))).toContain("Reconnect");
  });
});
