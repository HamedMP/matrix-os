// @vitest-environment jsdom
import React from "react";
import "@testing-library/jest-dom/vitest";
import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

// Figma 93.5 "Chat · run on a computer" in Electron Studio's composer context row: the computer item opens the Run on
// menu (the owner's computers with their marks); a new or empty chat switches computers, a started chat stays on its
// computer and the others say "Start a new chat to switch".
vi.mock("../../desktop/src/renderer/src/features/chat/use-desktop-studio-v2-chat", () => ({ useDesktopStudioV2Chat: () => true }));
const { SharedChatComposer } = await import("../../desktop/src/renderer/src/features/chat/SharedChatComposer");
const { useConnection } = await import("../../desktop/src/renderer/src/stores/connection");
const { useRuntimeComputers } = await import("../../desktop/src/renderer/src/stores/runtime-computers");

const computer = (runtimeSlot: string, label: string, availability = "available") => ({
  handle: "alice", runtimeSlot, label, availability, kind: "customer", capabilities: [],
  gatewayPath: runtimeSlot === "primary" ? "/vm/alice" : `/vm/alice?runtime=${runtimeSlot}`,
});

let select: ReturnType<typeof vi.fn>;

function Composer({ chatStarted }: { chatStarted: boolean }) {
  return <SharedChatComposer value="" onChange={vi.fn()} onSubmit={vi.fn()} busy={false}
    catalog={{ revision: "test", drivers: [], instances: [] }} selection={null} onSelectionChange={vi.fn()}
    instanceLocked={false} chatStarted={chatStarted} />;
}

beforeEach(() => {
  vi.stubGlobal("ResizeObserver", class { observe() {} unobserve() {} disconnect() {} });
  select = vi.fn(async () => true);
  useConnection.setState({ runtimeSlot: "primary" } as never);
  useRuntimeComputers.setState({
    status: "ready", runtimeSlot: "primary", select,
    computers: [computer("primary", "Main Computer"), computer("work", "Additional Computer"), computer("spare", "Preview Computer", "unavailable")] as never,
  });
});
afterEach(() => { cleanup(); vi.unstubAllGlobals(); });

describe("Electron Studio Chat Run on (Figma 93.5)", () => {
  // Fault: the context row only named the computer, with no way to pick where a new chat runs.
  it("opens Run on from the context row and switches computers for a new chat", async () => {
    render(<Composer chatStarted={false} />);
    const row = screen.getByTestId("composer-context-row");
    fireEvent.click(within(row).getByRole("button", { name: "Run on Main Computer" }));
    const list = await screen.findByRole("listbox", { name: "Run on" });
    const options = within(list).getAllByRole("option");
    expect(options.map((option) => option.getAttribute("aria-label"))).toEqual([
      "Main Computer", "Additional Computer", "Preview Computer, Unavailable",
    ]);
    expect(options[0]).toHaveAttribute("aria-selected", "true");
    expect(options[0]!.querySelector(".st-computer-mark")).not.toBeNull();
    expect(options[2]).toHaveAttribute("aria-disabled", "true");
    fireEvent.click(options[1]!);
    expect(select).toHaveBeenCalledWith("work");
    expect(screen.queryByRole("listbox", { name: "Run on" })).toBeNull();
  });

  // Fault: a started chat could move to another computer, splitting its history.
  it("keeps a started chat on its computer and says how to switch", async () => {
    render(<Composer chatStarted />);
    fireEvent.click(screen.getByRole("button", { name: "Run on Main Computer" }));
    const list = await screen.findByRole("listbox", { name: "Run on" });
    const other = within(list).getByRole("option", { name: "Additional Computer, Start a new chat to switch" });
    expect(other).toHaveAttribute("aria-disabled", "true");
    fireEvent.click(other);
    expect(select).not.toHaveBeenCalled();
  });
});
