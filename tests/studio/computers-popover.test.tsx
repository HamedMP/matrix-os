// @vitest-environment jsdom
// Outcome: the status bar opens a Computers popover that refreshes on open without hiding what it
// already shows (ENG-736), and a computer opens in its own tab. Faults detected: no refresh on open,
// rows hidden while refreshing, offline computers with no Reconnect, a removed computer's tab blank.
import React, { useState } from "react";
import "@testing-library/jest-dom/vitest";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { ComputersPopover, ComputerTab, FIXTURE_COMPUTERS } from "@matrix-os/ui/studio";

afterEach(cleanup);

function Harness(props: { onRefresh: () => void; onOpenComputer: (id: string) => void; onReconnect: (id: string) => void; onShowAll?: () => void; onManage?: () => void }) {
  const [open, setOpen] = useState(false);
  return (
    <ComputersPopover
      open={open}
      onOpenChange={setOpen}
      trigger={<button type="button">4 computers</button>}
      computers={[
        { id: "computer:main", label: "Main computer", kind: "matrix", connection: "connected", meta: "7 running", version: "0.1.33" },
        { id: "computer:kiki", label: "kiki-staging", kind: "matrix", connection: "offline", meta: "retry 3" },
      ]}
      {...props}
    />
  );
}

describe("Computers popover", () => {
  // Hamed 2026-12-13: the status bar's computers menu needs a way to all computers and to manage them.
  it("links to all computers and to managing them, closing the popover", () => {
    const onShowAll = vi.fn();
    const onManage = vi.fn();
    render(<Harness onRefresh={vi.fn()} onOpenComputer={vi.fn()} onReconnect={vi.fn()} onShowAll={onShowAll} onManage={onManage} />);
    fireEvent.click(screen.getByRole("button", { name: "4 computers" }));
    fireEvent.click(screen.getByRole("button", { name: "All computers" }));
    expect(onShowAll).toHaveBeenCalledOnce();
    expect(screen.queryByText("Computers · 2")).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "4 computers" }));
    fireEvent.click(screen.getByRole("button", { name: "Manage computers" }));
    expect(onManage).toHaveBeenCalledOnce();
    expect(screen.queryByText("Computers · 2")).toBeNull();
  });

  it("refreshes on open, keeps rows, reconnects and opens a computer tab", () => {
    const onRefresh = vi.fn();
    const onOpenComputer = vi.fn();
    const onReconnect = vi.fn();
    render(<Harness onRefresh={onRefresh} onOpenComputer={onOpenComputer} onReconnect={onReconnect} />);
    fireEvent.click(screen.getByRole("button", { name: "4 computers" }));
    expect(onRefresh).toHaveBeenCalledTimes(1);
    expect(screen.getByText("Computers · 2")).toBeInTheDocument();
    expect(screen.getByText(/7 running · 0.1.33/)).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Reconnect" }));
    expect(onReconnect).toHaveBeenCalledWith("computer:kiki");
    fireEvent.click(screen.getAllByRole("button", { name: "Open in tab" })[0]!);
    expect(onOpenComputer).toHaveBeenCalledWith("computer:main");
  });
});

describe("Computer tab", () => {
  it("shows health, ports and what runs there", () => {
    render(<ComputerTab computer={FIXTURE_COMPUTERS[0]!} ports={2} version="0.1.33" />);
    expect(screen.getByRole("region", { name: "Health" })).toHaveTextContent("Connected");
    expect(screen.getByRole("region", { name: "Ports" })).toHaveTextContent("2 open");
    expect(screen.getByRole("region", { name: /Running here · 2/ })).toHaveTextContent("fix-ci · claude");
  });

  it("a removed computer says so instead of a blank tab", () => {
    render(<ComputerTab computer={null} />);
    expect(screen.getByText("This computer was removed")).toBeInTheDocument();
  });
});
