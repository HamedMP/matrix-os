// @vitest-environment jsdom
// Spec 2797 protected core: the system button. Faults caught: no way to reach
// Settings (for example to connect an AI subscription) from the blackboard,
// and no way to leave it.
import React from "react";
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("../../../shell/src/components/Settings", () => ({
  Settings: ({ open, defaultSection, onOpenChange }: { open: boolean; defaultSection?: string; onOpenChange(open: boolean): void }) =>
    open ? <div role="dialog" aria-label="Settings">section:{defaultSection}<button type="button" onClick={() => onOpenChange(false)}>Close settings</button></div> : null,
}));

import { useDesktopMode } from "../../../shell/src/stores/desktop-mode";
import { SystemBar } from "../../../shell/src/blackboard/SystemBar";

describe("blackboard system bar", () => {
  beforeEach(() => {
    useDesktopMode.setState({ mode: "blackboard", previousMode: null });
  });
  afterEach(() => cleanup());

  it("opens Settings on Agents & providers and closes it again", async () => {
    render(<SystemBar />);
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "Settings" }));
    });
    expect(screen.getByRole("dialog", { name: "Settings" }).textContent).toContain("section:agents-providers");
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "Close settings" }));
    });
    expect(screen.queryByRole("dialog", { name: "Settings" })).toBeNull();
  });

  it("switches to Desktop and to Canvas", () => {
    render(<SystemBar />);
    fireEvent.click(screen.getByRole("button", { name: "Canvas view" }));
    expect(useDesktopMode.getState().mode).toBe("canvas");
    fireEvent.click(screen.getByRole("button", { name: "Desktop view" }));
    expect(useDesktopMode.getState().mode).toBe("desktop");
  });
});
