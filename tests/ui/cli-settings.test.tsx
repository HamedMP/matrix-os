// @vitest-environment jsdom
import React from "react";
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { CLI_INSTALL_COMMAND, CliSettings } from "../../packages/ui/src/connect-agent";

afterEach(cleanup);

describe("Settings · CLI (3g.10)", () => {
  // Fault: Web shows a version badge it cannot know, or toggles that nothing acts on.
  it("shows no badge and no behaviour toggles without a probe or handlers (Web)", () => {
    render(<CliSettings />);
    expect(screen.queryByText(/Installed/)).toBeNull();
    expect(screen.queryByText("Behaviour")).toBeNull();
    expect(screen.getByText(CLI_INSTALL_COMMAND)).toBeTruthy();
  });

  it("shows the installed version and wired behaviour on Electron, and copies commands", async () => {
    const copy = vi.fn(async () => undefined);
    const onToggleOpenLinks = vi.fn();
    render(<CliSettings installedVersion="0.3.23" copy={copy} behaviour={{ openLinksInStudio: true, shellIntegration: false, profileLabel: "Main computer",
      onToggleOpenLinks, onToggleShellIntegration: vi.fn(), onChooseProfile: vi.fn() }} />);
    expect(screen.getByText("Installed 0.3.23")).toBeTruthy();
    await act(async () => { fireEvent.click(screen.getByLabelText(`Copy ${CLI_INSTALL_COMMAND}`)); });
    expect(copy).toHaveBeenCalledWith(CLI_INSTALL_COMMAND);
    fireEvent.click(screen.getByRole("switch", { name: "Open links from the CLI in Studio" }));
    expect(onToggleOpenLinks).toHaveBeenCalledWith(false);
  });
});
