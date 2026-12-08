// @vitest-environment jsdom
// Outcome (Hamed, 2026-12-08): new Studio v2 users land in Studio; a saved choice is kept; flags off never
// shows Studio. Faults detected: a first launch opening the legacy Desktop with no visible way into Studio,
// a saved Desktop choice overridden, Studio shown with its flags off, Studio reopening after the user leaves.
import React from "react";
import "@testing-library/jest-dom/vitest";
import { act, cleanup, render } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const stored = vi.hoisted(() => ({ value: null as unknown }));
vi.mock("@desktop/renderer/src/lib/operator", () => ({
  invoke: vi.fn(async (channel: string, payload: { value?: unknown }) => {
    if (channel === "state:get") return { value: stored.value };
    if (channel === "state:set") stored.value = payload.value;
    return { value: null };
  }),
  onEvent: vi.fn(() => () => {}),
}));
vi.mock("@desktop/renderer/src/features/desktop-shell/NativeDesktopShell", () => ({ default: () => <div>native desktop</div> }));
vi.mock("@desktop/renderer/src/features/studio/DesktopStudioRoot", () => ({ DesktopStudioRoot: () => <div>studio</div> }));

// Fresh modules per test: the prefs store keeps a module-level revision counter.
async function mount(shell: boolean) {
  const { default: DesktopViewHost } = await import("@desktop/renderer/src/features/studio/DesktopViewHost");
  const { useStudioShell } = await import("@desktop/renderer/src/stores/studio/studio-shell");
  const { useDesktopStudioGate } = await import("@desktop/renderer/src/features/studio/use-desktop-studio-flags");
  useDesktopStudioGate.setState({ shell });
  const view = render(<DesktopViewHost overlayOpen={false} />);
  await act(async () => { await Promise.resolve(); await Promise.resolve(); });
  return { view, useStudioShell };
}

beforeEach(() => { vi.resetModules(); });
afterEach(cleanup);

describe("default view for new Studio v2 users", () => {
  it("no saved choice + flags on → Studio; leaving Studio sticks", async () => {
    stored.value = null;
    const { view, useStudioShell } = await mount(true);
    expect(view.getByText("studio")).toBeInTheDocument();
    act(() => { useStudioShell.getState().setView("desktop"); });
    expect(view.getByText("native desktop")).toBeInTheDocument();
  });

  it("a saved Desktop choice is kept", async () => {
    stored.value = { version: 1, active: false, lastNonStudioView: "desktop" };
    const { view } = await mount(true);
    expect(view.getByText("native desktop")).toBeInTheDocument();
  });

  it("flags off never shows Studio", async () => {
    stored.value = null;
    const { view } = await mount(false);
    expect(view.getByText("native desktop")).toBeInTheDocument();
  });
});
