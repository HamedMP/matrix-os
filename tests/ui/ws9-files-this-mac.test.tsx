// @vitest-environment jsdom
import React from "react";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { FilesExplorer, type FilesComputer } from "../../packages/ui/src/files";

/**
 * This computer in Files (Phase 1, Hamed 14:5x): Electron reads This computer through its local gateway when it runs.
 * When it doesn't, Files says so and offers Start This computer only when the host can start it (WS-3
 * startComputer('local')); it never shows another computer instead.
 */
afterEach(cleanup);
const stopped: FilesComputer = { id: "local", name: "This computer", kind: "this_mac", status: "offline", provider: null };

describe("Files › This computer not running", () => {
  it("says This computer isn't running, with Start This computer when the host can start it", () => {
    const onStartComputer = vi.fn();
    render(<FilesExplorer computers={[stopped]} onStartComputer={onStartComputer} />);
    expect(screen.getByText("This computer isn't running")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Start This computer" }));
    expect(onStartComputer).toHaveBeenCalledWith(stopped);
  });

  it("offers no Start button when the host can't start it", () => {
    render(<FilesExplorer computers={[stopped]} />);
    expect(screen.getByText("This computer isn't running")).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Start This computer" })).toBeNull();
  });
});
