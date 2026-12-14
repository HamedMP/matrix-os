// @vitest-environment jsdom
import React, { useContext } from "react";
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, expect, test, vi } from "vitest";
import { StudioViewMenuContext } from "@matrix-os/ui/studio";
import { WebViewHost } from "../../shell/src/components/studio/WebViewHost";
import { STUDIO_SHELL_STORAGE_KEY, useWebStudioShell, useWebStudioView } from "../../shell/src/stores/studio/studio-shell";
import { useDesktopMode } from "../../shell/src/stores/desktop-mode";
import { DEFAULT_STUDIO_LAYOUT_PREFS } from "@matrix-os/contracts/studio";

const rollout = vi.hoisted(() => {
  let shell = true;
  const listeners = new Set<() => void>();
  return {
    subscribe(listener: () => void) { listeners.add(listener); return () => { listeners.delete(listener); }; },
    read: () => shell,
    set(value: boolean) { shell = value; for (const listener of listeners) listener(); },
  };
});

vi.mock("@/components/studio/use-shell-studio-flags", async () => {
  const { createContext, useSyncExternalStore } = await import("react");
  return {
    useShellStudioFlags: () => ({ shell: useSyncExternalStore(rollout.subscribe, rollout.read) }),
    useShellFlagLookup: () => () => false,
    useWebStoreGatewayFlag: () => false,
    WebStoreFlagContext: createContext(false),
  };
});
vi.mock("@/components/Desktop", () => ({
  Desktop: () => {
    const open = useContext(StudioViewMenuContext);
    const mode = useDesktopMode(state => state.mode);
    return <><h1>{mode}</h1>{open && <button onClick={open}>Studio view</button>}</>;
  },
}));
vi.mock("../../shell/src/components/studio/WebStudio", () => ({
  WebStudio: ({ onViewChange }: { onViewChange: (mode: "desktop") => void }) =>
    <><h1>Studio</h1><button onClick={() => onViewChange("desktop")}>Desktop view</button></>,
}));

afterEach(() => {
  cleanup();
  useWebStudioView.getState().setScope(null);
  rollout.set(true);
  localStorage.clear();
});

test.each(["desktop", "canvas"] as const)("a remembered Studio visit starts in %s with the saved layout", async (mode) => {
  useDesktopMode.getState().setMode(mode);
  localStorage.setItem(STUDIO_SHELL_STORAGE_KEY, JSON.stringify({
    state: { version: 1, active: true, lastNonStudioView: mode, layout: { ...DEFAULT_STUDIO_LAYOUT_PREFS, sidebarWidth: 305 } },
    version: 0,
  }));
  await useWebStudioShell.persist.rehydrate();
  render(<WebViewHost sessionId="owner-session" />);
  expect(screen.getByRole("heading", { name: mode })).toBeTruthy();
  expect(useWebStudioShell.getState().layout.sidebarWidth).toBe(305);
  act(() => useWebStudioShell.getState().setView("studio"));
  expect(screen.queryByRole("heading", { name: "Studio" })).toBeNull();
  fireEvent.click(screen.getByRole("button", { name: "Studio view" }));
  expect(screen.getByRole("heading", { name: "Studio" })).toBeTruthy();
});

test("Ctrl+Cmd+3 opens Studio for one owner and closes it when admission changes", () => {
  useDesktopMode.getState().setMode("desktop");
  const view = render(<WebViewHost sessionId="owner-session" />);
  fireEvent.keyDown(window, { code: "Digit3", metaKey: true, ctrlKey: true });
  expect(screen.getByRole("heading", { name: "Studio" })).toBeTruthy();
  view.rerender(<WebViewHost sessionId="replacement-session" />);
  expect(screen.getByRole("heading", { name: "desktop" })).toBeTruthy();
  fireEvent.keyDown(window, { code: "Digit3", metaKey: true, ctrlKey: true });
  act(() => rollout.set(false));
  expect(screen.getByRole("heading", { name: "desktop" })).toBeTruthy();
  expect(screen.queryByRole("button", { name: "Studio view" })).toBeNull();
});
