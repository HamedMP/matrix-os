// @vitest-environment jsdom
// Outcome: the setup checklist only claims what really happened. Faults detected: an item ticked
// without its fact, "all set" with zero facts, the card staying after everything was observed.
import React from "react";
import "@testing-library/jest-dom/vitest";
import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import { checklistProgress, SetupChecklist, SETUP_CHECKLIST, StudioHome } from "@matrix-os/ui/studio";

afterEach(cleanup);

describe("setup checklist", () => {
  it("ticks only observed facts and is never all set with zero facts", () => {
    expect(checklistProgress([])).toMatchObject({ done: 0, total: SETUP_CHECKLIST.length, allSet: false });
    expect(checklistProgress([], [])).toMatchObject({ allSet: false });
    const some = checklistProgress(["terminal-opened", "computer-connected"]);
    expect(some.items.filter((i) => i.checked).map((i) => i.id)).toEqual(["computer-connected", "terminal-opened"]);
  });

  it("shows progress and disappears once every item was observed", () => {
    const { rerender, container } = render(<SetupChecklist facts={["computer-connected"]} />);
    expect(screen.getByRole("region", { name: "Set up Matrix" })).toHaveTextContent("1 of 5");
    expect(screen.getAllByLabelText("Done")).toHaveLength(1);
    rerender(<SetupChecklist facts={SETUP_CHECKLIST.map((i) => i.id)} />);
    expect(container).toBeEmptyDOMElement();
  });

  // Copy P1 (bugs/visual-copy-studio-shell.md #2): the terminal row said "(⌘T)" on Linux while the footer said Ctrl+T.
  it("names the terminal shortcut with this platform's keys", () => {
    const platform = Object.getOwnPropertyDescriptor(navigator, "platform");
    try {
      Object.defineProperty(navigator, "platform", { configurable: true, value: "Linux x86_64" });
      const linux = render(<SetupChecklist facts={[]} />);
      expect(screen.getByText("Open a terminal (Ctrl+T).")).toBeInTheDocument();
      linux.unmount();
      Object.defineProperty(navigator, "platform", { configurable: true, value: "MacIntel" });
      render(<SetupChecklist facts={[]} />);
      expect(screen.getByText("Open a terminal (⌘T).")).toBeInTheDocument();
    } finally {
      if (platform) Object.defineProperty(navigator, "platform", platform);
      else Reflect.deleteProperty(navigator, "platform");
    }
  });

  // fid-shell 2bdc2964af: Web binds Alt+Shift+T (the browser keeps Ctrl+T). The checklist row must name the key the
  // host really receives, the same one as the home hint row.
  it("names the host's terminal key on the checklist row", () => {
    const platform = Object.getOwnPropertyDescriptor(navigator, "platform");
    try {
      Object.defineProperty(navigator, "platform", { configurable: true, value: "Linux x86_64" });
      render(<StudioHome place="Main computer" onNewChat={() => {}} onNewTerminal={() => {}} checklist={{ facts: [] }} keys={{ terminal: "Alt+Shift+T", chat: "Alt+Shift+N" }} />);
      expect(screen.getByText("Open a terminal (Alt+Shift+T).")).toBeInTheDocument();
      expect(screen.queryByText("Open a terminal (Ctrl+T).")).toBeNull();
    } finally {
      if (platform) Object.defineProperty(navigator, "platform", platform);
      else Reflect.deleteProperty(navigator, "platform");
    }
  });
});
