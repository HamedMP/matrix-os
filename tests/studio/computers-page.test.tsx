// @vitest-environment jsdom
// Outcome: the Computers page lists every kind with what it is and what runs there, and Remove is
// deliberate and honest. Faults detected: Remove without typing the name, copy implying files are deleted,
// a Matrix computer offered for removal here, unavailable add choices shown.
import React from "react";
import "@testing-library/jest-dom/vitest";
import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { ComputersPage } from "@matrix-os/ui/studio";

beforeAll(() => {
  HTMLDialogElement.prototype.showModal = function showModal(this: HTMLDialogElement) { this.setAttribute("open", ""); };
  HTMLDialogElement.prototype.close = function close(this: HTMLDialogElement) { this.removeAttribute("open"); };
});
afterEach(cleanup);

const computers = [
  { id: "computer:main", label: "Main computer", kind: "matrix" as const, kindLabel: "Matrix computer", connection: "connected" as const, version: "v2026.12.07", running: "7 terminals" },
  { id: "local", label: "This Mac", kind: "local" as const, kindLabel: "Local", connection: "connected" as const },
  { id: "ssh:build-server", label: "build-server", kind: "ssh" as const, kindLabel: "SSH · matrix@build-server.local", connection: "offline" as const, removable: true, lastSeen: "3 days ago" },
];

describe("Computers page", () => {
  it("shows every computer with where, version, running and last seen", () => {
    render(<ComputersPage computers={computers} addChoices={["ssh", "matrix"]} onAdd={vi.fn()} onOpen={vi.fn()} onReconnect={vi.fn()} onRemove={vi.fn()} />);
    expect(within(screen.getByRole("region", { name: "Main computer" })).getByText("7 terminals")).toBeInTheDocument();
    expect(within(screen.getByRole("region", { name: "This Mac" })).getByText("Nothing running")).toBeInTheDocument();
    expect(within(screen.getByRole("region", { name: "build-server" })).getByText("3 days ago")).toBeInTheDocument();
    expect(within(screen.getByRole("region", { name: "Main computer" })).queryByRole("button", { name: "Remove…" })).toBeNull();
  });

  it("Remove requires typing the name and says what keeps running", () => {
    const onRemove = vi.fn();
    render(<ComputersPage computers={computers} addChoices={["ssh"]} onAdd={vi.fn()} onOpen={vi.fn()} onReconnect={vi.fn()} onRemove={onRemove} />);
    fireEvent.click(screen.getByRole("button", { name: "Remove…" }));
    expect(screen.getByText(/keep running on that machine, and nothing on it is deleted/)).toBeInTheDocument();
    const remove = screen.getByRole("button", { name: "Remove" });
    expect(remove).toBeDisabled();
    fireEvent.change(screen.getByLabelText("Type build-server to confirm"), { target: { value: "build-server" } });
    fireEvent.click(remove);
    expect(onRemove).toHaveBeenCalledWith("ssh:build-server");
  });

  it("lists only the add choices the host can do", () => {
    const onAdd = vi.fn();
    render(<ComputersPage computers={[]} addChoices={["ssh", "matrix"]} onAdd={onAdd} onOpen={vi.fn()} onReconnect={vi.fn()} onRemove={vi.fn()} />);
    fireEvent.click(screen.getByRole("button", { name: /Add a computer/ }));
    const list = screen.getByRole("list", { name: "Add a computer" });
    expect(within(list).getAllByRole("button").map((b) => b.textContent)).toEqual([expect.stringContaining("SSH server"), expect.stringContaining("Matrix computer")]);
    fireEvent.click(within(list).getByRole("button", { name: /SSH server/ }));
    expect(onAdd).toHaveBeenCalledWith("ssh");
  });
});
