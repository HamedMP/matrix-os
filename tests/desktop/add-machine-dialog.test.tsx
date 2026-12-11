// @vitest-environment jsdom
import React from "react";
import { act, fireEvent, render, screen, within } from "@testing-library/react";
import { beforeAll, describe, expect, it, vi } from "vitest";
import { AddMachineDialog, type AddMachineDialogProps } from "@desktop/renderer/src/features/terminal-window/AddMachineDialog";

const dnsName = "build-box.tail.ts.net";

beforeAll(() => {
  HTMLDialogElement.prototype.showModal = function () { this.open = true; };
  HTMLDialogElement.prototype.close = function () { this.open = false; };
});

async function openFailedPeer(openResult = Promise.resolve(false)) {
  const onAdd = vi.fn<AddMachineDialogProps["onAdd"]>().mockResolvedValue({ ok: false, reason: "unreachable" });
  const onOpenSsh = vi.fn<AddMachineDialogProps["onOpenSsh"]>().mockReturnValue(openResult);
  const props: AddMachineDialogProps = {
    open: true, onAdd, onOpenSsh, onClose: vi.fn(), onInstall: vi.fn(),
    loadPeers: async () => ({ status: "ready", peers: [
      { name: "Build Box", dnsName, os: "linux", online: true, tailscaleSsh: true },
    ] }),
  };
  const { rerender } = render(<AddMachineDialog {...props} />);
  const dialog = within(screen.getByRole("dialog", { name: "Add machine" }));
  fireEvent.click(await dialog.findByRole("button", { name: "Add Build Box" }));
  await dialog.findByRole("button", { name: "Open in terminal" });
  return { dialog, onAdd, onOpenSsh, props, rerender };
}

describe("Add machine Tailnet retry", () => {
  it("shows the attempted DNS name and opens that exact default-user attempt", async () => {
    const { dialog, onAdd, onOpenSsh } = await openFailedPeer();
    const address = dialog.getByRole<HTMLInputElement>("textbox", { name: "ssh address" });
    expect(address.value).toBe(dnsName);
    expect(address.disabled).toBe(false);
    expect(onAdd).toHaveBeenNthCalledWith(1, dnsName, "build-box", { tailscaleSsh: true });
    fireEvent.click(dialog.getByRole("button", { name: "Open in terminal" }));
    expect(onOpenSsh).toHaveBeenNthCalledWith(1, dnsName, { tailscaleSsh: true });
    await dialog.findByText("Couldn't open a terminal. Try again.");
  });

  it("retries with a user and opens that retry over the same transport", async () => {
    const { dialog, onAdd, onOpenSsh } = await openFailedPeer();
    const address = dialog.getByRole("textbox", { name: "ssh address" });
    const retry = `dev@${dnsName}`;
    fireEvent.change(address, { target: { value: retry } });
    fireEvent.click(dialog.getByRole("button", { name: "Add" }));
    fireEvent.click(await dialog.findByRole("button", { name: "Open in terminal" }));
    expect(onAdd.mock.calls[1]?.[2]).toEqual({ tailscaleSsh: true });
    expect(onAdd.mock.calls[1]?.[0]).toBe(retry);
    expect(onOpenSsh).toHaveBeenCalledWith(retry, { tailscaleSsh: true });
    await dialog.findByText("Couldn't open a terminal. Try again.");
  });

  it("drops the peer transport when another host is tried and opens that exact attempt", async () => {
    const { dialog, onAdd, onOpenSsh } = await openFailedPeer();
    const address = dialog.getByRole("textbox", { name: "ssh address" });
    fireEvent.change(address, { target: { value: "dev@another-host:2222" } });
    fireEvent.change(dialog.getByRole("textbox", { name: "Identity file" }), { target: { value: "~/.ssh/id_other" } });
    fireEvent.click(dialog.getByRole("button", { name: "Add" }));
    fireEvent.click(await dialog.findByRole("button", { name: "Open in terminal" }));
    expect(onAdd.mock.calls[1]?.[2]).toEqual({ identity: "~/.ssh/id_other" });
    expect(onOpenSsh).toHaveBeenCalledWith("dev@another-host:2222", { identity: "~/.ssh/id_other" });
    await dialog.findByText("Couldn't open a terminal. Try again.");

    fireEvent.change(dialog.getByRole("textbox", { name: "Identity file" }), { target: { value: "" } });
    fireEvent.change(address, { target: { value: `dev@${dnsName}` } });
    fireEvent.click(dialog.getByRole("button", { name: "Add" }));
    await dialog.findByRole("button", { name: "Open in terminal" });
    expect(onAdd.mock.calls[2]?.[2]).toBeUndefined();
  });

  it("opens recovery once and ignores success after the original form is gone", async () => {
    const pending = Promise.withResolvers<boolean>();
    const { dialog, onOpenSsh, props, rerender } = await openFailedPeer(pending.promise);
    const open = dialog.getByRole<HTMLButtonElement>("button", { name: "Open in terminal" });
    fireEvent.click(open);
    fireEvent.click(open);
    expect(onOpenSsh).toHaveBeenCalledTimes(1);
    expect(open.disabled).toBe(true);

    rerender(<AddMachineDialog {...props} open={false} />);
    rerender(<AddMachineDialog {...props} />);
    await act(async () => pending.resolve(true));
    expect(props.onClose).not.toHaveBeenCalled();
    expect(screen.getByRole("dialog", { name: "Add machine" })).toBeTruthy();
  });
});
