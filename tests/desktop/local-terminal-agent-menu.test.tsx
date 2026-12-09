// @vitest-environment jsdom
// This Mac's "+" menu says which agents the user's shell can start (Figma 25.1).
// Fault caught: Pi offered as startable when the shell cannot find it, so the
// terminal opens only to print "command not found: pi".
import React from "react";
import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { NewLocalTerminalMenu } from "@desktop/renderer/src/features/terminal-window/LocalTerminalActions";

afterEach(cleanup);

async function open(loadAgents: () => Promise<unknown>) {
  const onCreate = vi.fn();
  render(<NewLocalTerminalMenu compact creating={false} onCreate={onCreate} loadAgents={loadAgents as never} />);
  fireEvent.pointerDown(screen.getByRole("button", { name: "New terminal" }), { button: 0, ctrlKey: false });
  return { onCreate, menu: await screen.findByRole("menu") };
}

describe("This Mac new terminal menu", () => {
  it("marks each agent Installed or Not found, and only starts installed ones", async () => {
    const { onCreate, menu } = await open(async () => ({ claude: true, codex: true, opencode: true, pi: false }));
    const pi = await within(menu).findByRole("menuitem", { name: "Pi" });
    expect(pi.getAttribute("aria-disabled")).toBe("true");
    expect(within(pi).getByText("Not found in your shell")).toBeTruthy();
    const opencode = within(menu).getByRole("menuitem", { name: "OpenCode" });
    expect(within(opencode).getByText("Installed")).toBeTruthy();
    fireEvent.click(pi);
    expect(onCreate).not.toHaveBeenCalled();
    fireEvent.click(opencode);
    expect(onCreate).toHaveBeenCalledWith({ agent: "opencode" });
  });

  it("keeps every agent startable, without a status, when the check fails", async () => {
    const { onCreate, menu } = await open(async () => { throw new Error("unavailable"); });
    const pi = await within(menu).findByRole("menuitem", { name: "Pi" });
    expect(pi.getAttribute("aria-disabled")).toBeNull();
    expect(within(menu).queryByText("Installed")).toBeNull();
    expect(within(menu).queryByText("Not found in your shell")).toBeNull();
    fireEvent.click(pi);
    expect(onCreate).toHaveBeenCalledWith({ agent: "pi" });
  });
});
