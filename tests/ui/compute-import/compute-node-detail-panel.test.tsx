// @vitest-environment jsdom
// Figma 3g.8: a paired computer's row chevron opens its detail inside the shared ComputerDetailView (fid-settings
// 9fc33bcb37): facts, live readiness, Rename and Remove. Faults caught: a node can be renamed although the
// platform can't store it; Remove skips the typed-name confirm; a failed remove looks like success.
import React from "react";
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import type { ComputeNode, Readiness } from "@matrix-os/contracts/compute-nodes";
import { MatrixClientError } from "@matrix-os/client";
import { ComputeNodeDetailPanel } from "../../../packages/ui/src/compute-onboarding/index.js";

const NOW = Date.parse("2026-12-09T18:00:00.000Z");
const node: ComputeNode = {
  id: "b5e2bec4-6fae-4f86-ba9b-1349d98f9807", displayName: "old-thinkpad", os: "linux", osLabel: null, hardwareLabel: null, arch: "x86_64",
  footprint: "lightweight", transport: "ssh", latencyMs: null, profile: null, agentVersion: "0.1.0", updateAvailable: null,
  hasBrowser: false, keepAwakeOnAc: false, online: true, runningAgents: null, reclaimableBytes: null,
  lastSeenAt: "2026-12-09T17:59:30.000Z", capacity: null, issues: [], revision: 3,
};
const readiness: Readiness = { nodeId: node.id, checks: ["transport", "identity", "engine", "capacity", "power"].map((id) => ({ id: id as never, label: id, state: "pending" as const, detail: null })) };

beforeAll(() => {
  // jsdom has no modal dialogs.
  HTMLDialogElement.prototype.showModal = vi.fn(function (this: HTMLDialogElement) { this.open = true; });
  HTMLDialogElement.prototype.close = vi.fn(function (this: HTMLDialogElement) { this.open = false; });
});
afterEach(cleanup);

function setup(remove = vi.fn(async () => undefined)) {
  const onBack = vi.fn();
  const onRemoved = vi.fn();
  const client = { readiness: vi.fn(async () => readiness), remove };
  render(<ComputeNodeDetailPanel node={node} at={NOW} client={client as never} onBack={onBack} onRemoved={onRemoved} />);
  return { onBack, onRemoved, client, remove };
}

describe("a paired computer's detail panel", () => {
  it("shows the node's facts and readiness, with Rename not offered yet", async () => {
    const { onBack } = setup();
    expect(screen.getByText("old-thinkpad")).toBeTruthy();
    expect(screen.getByText("matrix-node v0.1.0")).toBeTruthy();
    expect(await screen.findByRole("list", { name: "Readiness checks" })).toBeTruthy();
    expect((screen.getByRole("button", { name: "Rename old-thinkpad" }) as HTMLButtonElement).disabled).toBe(true);
    fireEvent.click(screen.getByRole("button", { name: "← Computers" }));
    expect(onBack).toHaveBeenCalled();
  });

  it("removes only after the typed-name confirm, then hands back", async () => {
    const { remove, onRemoved } = setup();
    fireEvent.click(screen.getByRole("button", { name: "Remove old-thinkpad" }));
    const dialog = await screen.findByRole("dialog");
    fireEvent.change(within(dialog).getByLabelText("Type old-thinkpad to confirm"), { target: { value: "old-thinkpad" } });
    fireEvent.click(within(dialog).getByRole("button", { name: "Remove" }));
    await waitFor(() => expect(onRemoved).toHaveBeenCalled());
    expect(remove).toHaveBeenCalledWith({ nodeId: node.id, confirmName: "old-thinkpad", baseRevision: 3 });
  });

  it("says when removing failed and keeps the computer", async () => {
    vi.spyOn(console, "warn").mockImplementation(() => undefined);
    const { onRemoved } = setup(vi.fn(async () => { throw new MatrixClientError("unavailable"); }));
    fireEvent.click(screen.getByRole("button", { name: "Remove old-thinkpad" }));
    const dialog = await screen.findByRole("dialog");
    fireEvent.change(within(dialog).getByLabelText("Type old-thinkpad to confirm"), { target: { value: "old-thinkpad" } });
    fireEvent.click(within(dialog).getByRole("button", { name: "Remove" }));
    expect(await screen.findByText("Couldn't remove it. Nothing changed.")).toBeTruthy();
    expect(onRemoved).not.toHaveBeenCalled();
  });
});
