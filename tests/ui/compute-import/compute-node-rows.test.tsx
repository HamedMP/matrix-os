// @vitest-environment jsdom
// Settings › Computers (Figma 3g.8 `3049:12637`): each paired matrix-node machine is one compact row of the
// "Your computers" card: server mark · name · subtitle · Connected/Offline pill · chevron. Faults caught: a hero
// or skeleton stands in for rows; an unseen node reads as Offline instead of Connecting; a failed read shows
// stale placeholders.
import React from "react";
import { act, cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { ComputeNode } from "@matrix-os/contracts/compute-nodes";
import { useComputeNodeRows } from "../../../packages/ui/src/compute-onboarding/index.js";

const NOW = Date.parse("2026-12-09T18:00:00.000Z");
function node(overrides: Partial<ComputeNode> = {}): ComputeNode {
  return {
    id: "b5e2bec4-6fae-4f86-ba9b-1349d98f9807", displayName: "old-thinkpad", os: "linux", osLabel: null, hardwareLabel: null, arch: "x86_64",
    footprint: "lightweight", transport: "ssh", latencyMs: null, profile: null, agentVersion: "0.1.0", updateAvailable: null,
    hasBrowser: false, keepAwakeOnAc: false, online: true, runningAgents: null, reclaimableBytes: null,
    lastSeenAt: "2026-12-09T17:59:30.000Z", capacity: null, issues: [], revision: 1, ...overrides,
  };
}

function Probe({ list, onOpen, enabled = true }: { list: () => Promise<ComputeNode[]>; onOpen?: (n: ComputeNode) => void; enabled?: boolean }) {
  const rows = useComputeNodeRows({ enabled, client: () => ({ list } as never), now: () => NOW, onOpen });
  return <ul aria-label="rows">{rows}</ul>;
}

afterEach(cleanup);

describe("compute nodes as Your computers rows", () => {
  it("renders one compact row per node with the right pill", async () => {
    const onOpen = vi.fn();
    render(<Probe onOpen={onOpen} list={async () => [
      node(),
      node({ id: "1e7ca9f3-852b-413a-8012-71ec80c12a25", displayName: "pi5-homelab", transport: "tailscale", online: false, lastSeenAt: "2026-12-06T18:00:00.000Z" }),
      node({ id: "9a7ca9f3-852b-413a-8012-71ec80c12a25", displayName: "fresh-box", online: false, lastSeenAt: null }),
    ]} />);
    const rows = await screen.findAllByRole("listitem");
    expect(rows).toHaveLength(3);
    expect(within(rows[0]!).getByText("old-thinkpad")).toBeTruthy();
    expect(within(rows[0]!).getByText("SSH · matrix-node v0.1.0")).toBeTruthy();
    expect(within(rows[0]!).getByText("Connected")).toBeTruthy();
    expect(within(rows[1]!).getByText("Tailscale · last seen 3d ago")).toBeTruthy();
    expect(within(rows[1]!).getByText("Offline")).toBeTruthy();
    expect(within(rows[2]!).getByText("Connecting")).toBeTruthy();
    fireEvent.click(within(rows[0]!).getByRole("button", { name: "Open old-thinkpad" }));
    expect(onOpen).toHaveBeenCalledWith(expect.objectContaining({ id: "b5e2bec4-6fae-4f86-ba9b-1349d98f9807" }));
  });

  it("renders nothing while loading, on failure, or when off", async () => {
    vi.spyOn(console, "warn").mockImplementation(() => undefined);
    const pending = render(<Probe list={() => new Promise(() => undefined)} />);
    expect(pending.container.querySelectorAll("li")).toHaveLength(0);
    pending.unmount();
    render(<Probe list={async () => { throw new Error("unavailable"); }} />);
    await act(async () => { await Promise.resolve(); });
    expect(screen.queryAllByRole("listitem")).toHaveLength(0);
    cleanup();
    const list = vi.fn(async () => [node()]);
    render(<Probe enabled={false} list={list} />);
    await act(async () => { await Promise.resolve(); });
    expect(screen.queryAllByRole("listitem")).toHaveLength(0);
    expect(list).not.toHaveBeenCalled();
  });
});
