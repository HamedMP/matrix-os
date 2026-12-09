// @vitest-environment jsdom
// Figma 17.3 Ports: the status bar says how many dev servers listen on the computer and lists them. Faults detected:
// a count that never shows or shows "0 ports", rows missing their port or route, Copy link copying the wrong
// thing, "open externally" offered for a remote computer (localhost there is not the viewer's machine), and the
// shared loader hammering the gateway.
import React from "react";
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { PortsStatusSegment } from "../../../packages/ui/src/studio-ports/PortsStatusSegment.js";
import { listStudioPorts, registerStudioPortsLoader, resetStudioPortsForTests } from "../../../packages/ui/src/studio-ports/ports-client.js";

afterEach(() => { cleanup(); resetStudioPortsForTests(); vi.restoreAllMocks(); });

const TWO = [
  { port: 4000, label: "node", url: "http://localhost:4000" },
  { port: 5173, label: "vite", url: "http://localhost:5173" },
];
const loaderOf = (ports: typeof TWO) => vi.fn(async () => ({ ports, observedAt: new Date().toISOString() }));

describe("PortsStatusSegment", () => {
  it("shows the count, lists each port with its route, opens one in a Browser tab and copies its link", async () => {
    registerStudioPortsLoader(loaderOf(TWO));
    const onOpenInBrowser = vi.fn();
    const writeText = vi.fn(async () => undefined);
    Object.assign(navigator, { clipboard: { writeText } });
    render(<PortsStatusSegment computerId="computer:main" computerName="Main computer" onOpenInBrowser={onOpenInBrowser} />);
    const item = await screen.findByRole("button", { name: "2 ports on Main computer" });
    expect(item.textContent).toBe("2 ports");
    fireEvent.click(item);
    const popover = screen.getByRole("dialog", { name: "Ports" });
    const rows = within(popover).getAllByRole("listitem");
    expect(rows).toHaveLength(2);
    expect(rows[1]!.textContent).toContain(":5173");
    expect(rows[1]!.textContent).toContain("vite");
    expect(rows[1]!.textContent).toContain("Main computer → localhost:5173");
    fireEvent.click(within(rows[1]!).getByRole("button", { name: "Open :5173 in a Browser tab" }));
    expect(onOpenInBrowser).toHaveBeenCalledWith("http://localhost:5173");
    fireEvent.click(item);
    fireEvent.click(within(screen.getAllByRole("listitem")[0]!).getByRole("button", { name: "Copy link to :4000" }));
    await waitFor(() => expect(writeText).toHaveBeenCalledWith("http://localhost:4000"));
    // Remote computer: no "open in this computer's browser" for localhost.
    expect(screen.queryByRole("button", { name: /in your browser/ })).toBeNull();
    expect(screen.getByText("Open in a Browser tab or copy link.")).toBeTruthy();
  });

  // Fault: the footer promised a Browser tab the popover can't open (Web has Copy link only).
  it("only names the actions it offers", async () => {
    registerStudioPortsLoader(loaderOf(TWO));
    render(<PortsStatusSegment computerId="computer:main" computerName="Main computer" />);
    fireEvent.click(await screen.findByRole("button", { name: "2 ports on Main computer" }));
    expect(screen.getByText("Copy a link to open it.")).toBeTruthy();
    expect(screen.queryByRole("button", { name: /Browser tab/ })).toBeNull();
  });

  it("offers opening in your browser only when the host says the computer is this one", async () => {
    registerStudioPortsLoader(loaderOf(TWO.slice(1)));
    const onOpenExternal = vi.fn();
    render(<PortsStatusSegment computerId="local" computerName="This Mac" onOpenExternal={onOpenExternal} />);
    const item = await screen.findByRole("button", { name: "1 port on This Mac" });
    fireEvent.click(item);
    fireEvent.click(screen.getByRole("button", { name: "Open :5173 in your browser" }));
    expect(onOpenExternal).toHaveBeenCalledWith("http://localhost:5173");
  });

  it("shows nothing when no dev server listens or the computer can't be asked", async () => {
    registerStudioPortsLoader(loaderOf([]));
    const { container, unmount } = render(<PortsStatusSegment computerId="computer:main" computerName="Main computer" />);
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(container.textContent).toBe("");
    unmount();
    resetStudioPortsForTests();
    vi.spyOn(console, "warn").mockImplementation(() => undefined);
    registerStudioPortsLoader(vi.fn(async () => { throw new Error("503"); }));
    const second = render(<PortsStatusSegment computerId="computer:main" computerName="Main computer" />);
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(second.container.textContent).toBe("");
  });
});

describe("listStudioPorts", () => {
  it("answers [] without a loader, and reads each computer at most once per 2 s", async () => {
    expect(await listStudioPorts("computer:main")).toEqual([]);
    const loader = loaderOf(TWO);
    registerStudioPortsLoader(loader);
    await listStudioPorts("computer:main");
    await listStudioPorts("computer:main");
    expect(loader).toHaveBeenCalledTimes(1);
    expect((await listStudioPorts("computer:main")).map((entry) => entry.port)).toEqual([4000, 5173]);
  });
});
