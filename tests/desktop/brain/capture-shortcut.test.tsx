// @vitest-environment jsdom
import React, { useEffect } from "react";
import { act, cleanup, render } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { railItems, studioCommands, tabSurfaces } from "../../../packages/ui/src/studio/registry/registries.js";
import { registerBrainStudio } from "../../../desktop/src/renderer/src/features/brain/brain-registrations";
import { useBrainCaptureRequest } from "../../../packages/ui/src/brain/capture-request";

void React;

function Probe({ onKey }: { onKey(key: string | null): void }) {
  const key = useBrainCaptureRequest();
  useEffect(() => { onKey(key); }, [key, onKey]);
  return null;
}

vi.mock("../../../desktop/src/renderer/src/features/studio/use-desktop-studio-flags", () => ({
  useDesktopStudioGate: { getState: () => ({ shell: true }) },
  isDesktopStudioFlagOn: () => true,
}));

describe("Electron app-wide ⌘⇧C (brain.capture)", () => {
  afterEach(() => { cleanup(); railItems.clear(); studioCommands.clear(); tabSurfaces.clear(); });

  it("opens the Brain tab and raises one capture request per shortcut", async () => {
    const host = { openTab: vi.fn(), openSettings: vi.fn() };
    const remove = registerBrainStudio(host);
    const keys: Array<string | null> = [];
    render(<Probe onKey={(key) => keys.push(key)} />);
    await act(async () => { window.dispatchEvent(new CustomEvent("matrix:shortcut-action", { detail: { id: "brain.capture", phase: "down" } })); });
    expect(host.openTab).toHaveBeenCalledWith({ kind: "builtin", computerId: "local", path: "__brain__" }, { title: "Brain", focus: true });
    const first = keys.at(-1);
    expect(first).toMatch(/^shortcut:\d+$/);
    await act(async () => { window.dispatchEvent(new CustomEvent("matrix:shortcut-action", { detail: { id: "voice.talk", phase: "down" } })); });
    expect(host.openTab).toHaveBeenCalledTimes(1);
    await act(async () => { window.dispatchEvent(new CustomEvent("matrix:shortcut-action", { detail: { id: "brain.capture", phase: "down" } })); });
    expect(keys.at(-1)).not.toBe(first);
    remove();
    await act(async () => { window.dispatchEvent(new CustomEvent("matrix:shortcut-action", { detail: { id: "brain.capture", phase: "down" } })); });
    expect(host.openTab).toHaveBeenCalledTimes(2);
  });
});
