// @vitest-environment jsdom
// Paired matrix-node machines appear in Studio's computers sidebar (Figma 87.x, sidebar computers group),
// next to Main computer, This Mac and SSH machines. Faults caught: a paired node never shows up; an offline
// node looks connected; a node row reuses the `ssh:` id that starts herdr-core SSH terminals; one failed
// poll empties the sidebar.
import React from "react";
import { act, cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { ComputeNode } from "@matrix-os/contracts/compute-nodes";
import { MatrixClientError } from "@matrix-os/client";
import { computeNodesToTree, useComputeNodeComputers } from "../../../packages/ui/src/compute-onboarding/index.js";

const NOW = Date.parse("2026-12-09T18:00:00.000Z");
function node(overrides: Partial<ComputeNode> = {}): ComputeNode {
  return {
    id: "b5e2bec4-6fae-4f86-ba9b-1349d98f9807", displayName: "old-thinkpad", os: "linux", osLabel: null, hardwareLabel: null, arch: "x86_64",
    footprint: "lightweight", transport: "ssh", latencyMs: null, profile: null, agentVersion: "0.1.0", updateAvailable: null,
    hasBrowser: false, keepAwakeOnAc: false, online: true, runningAgents: null, reclaimableBytes: null,
    lastSeenAt: "2026-12-09T17:59:30.000Z", capacity: null, issues: [], revision: 1, ...overrides,
  };
}

afterEach(() => { cleanup(); vi.useRealTimers(); });

describe("compute nodes in the computers sidebar", () => {
  it("lists each node as a server, connected while its heartbeats arrive", () => {
    const [online, offline] = computeNodesToTree([
      node(),
      node({ id: "1e7ca9f3-852b-413a-8012-71ec80c12a25", displayName: "pi5-homelab", transport: "tailscale", online: false, lastSeenAt: "2026-12-06T18:00:00.000Z" }),
    ], NOW);
    expect(online).toEqual({ id: "node:b5e2bec4-6fae-4f86-ba9b-1349d98f9807", label: "old-thinkpad", kind: "ssh", connection: "connected", meta: "ssh", projects: [] });
    expect(offline).toMatchObject({ id: "node:1e7ca9f3-852b-413a-8012-71ec80c12a25", label: "pi5-homelab", connection: "offline", meta: "3d ago", stale: true });
    // Never the `ssh:` prefix that Studio uses to start herdr-core SSH terminals.
    expect(online!.id.startsWith("ssh:")).toBe(false);
  });

  it("says offline for a node that never sent a heartbeat", () => {
    expect(computeNodesToTree([node({ online: false, lastSeenAt: null })], NOW)[0]).toMatchObject({ connection: "offline", meta: "offline" });
  });

  it("polls the bound client, keeps the last list through a failed poll, and stays empty when disabled", async () => {
    vi.useFakeTimers();
    const list = vi.fn<() => Promise<ComputeNode[]>>()
      .mockResolvedValueOnce([node()])
      .mockRejectedValueOnce(new MatrixClientError("unavailable"))
      .mockResolvedValueOnce([node(), node({ id: "1e7ca9f3-852b-413a-8012-71ec80c12a25", displayName: "pi5-homelab" })]);
    vi.spyOn(console, "warn").mockImplementation(() => undefined);
    function Probe({ enabled }: { enabled: boolean }) {
      const computers = useComputeNodeComputers({ enabled, client: () => ({ list } as never), intervalMs: 1000, now: () => NOW });
      return <ul>{computers.map((computer) => <li key={computer.id}>{computer.label}</li>)}</ul>;
    }
    const view = render(<Probe enabled />);
    await act(async () => { await vi.advanceTimersByTimeAsync(0); });
    expect(screen.getAllByRole("listitem").map((item) => item.textContent)).toEqual(["old-thinkpad"]);
    await act(async () => { await vi.advanceTimersByTimeAsync(1000); });
    expect(screen.getAllByRole("listitem").map((item) => item.textContent)).toEqual(["old-thinkpad"]);
    await act(async () => { await vi.advanceTimersByTimeAsync(1000); });
    expect(screen.getAllByRole("listitem").map((item) => item.textContent)).toEqual(["old-thinkpad", "pi5-homelab"]);
    view.rerender(<Probe enabled={false} />);
    await act(async () => { await vi.advanceTimersByTimeAsync(5000); });
    expect(screen.queryAllByRole("listitem")).toHaveLength(0);
    expect(list).toHaveBeenCalledTimes(3);
  });
});

// Same pattern for the node list (sidebar and Settings rows): a slow read lands.
describe("node list refresh", () => {
  it("lets a list read slower than the interval land", async () => {
    vi.useFakeTimers();
    const list = vi.fn((options?: { signal?: AbortSignal }) => new Promise<ComputeNode[]>((resolve, reject) => {
      const timer = setTimeout(() => resolve([node()]), 1500);
      options?.signal?.addEventListener("abort", () => { clearTimeout(timer); reject(new DOMException("aborted", "AbortError")); });
    }));
    function Probe() {
      const computers = useComputeNodeComputers({ enabled: true, client: () => ({ list } as never), intervalMs: 1000, now: () => NOW });
      return <ul>{computers.map((computer) => <li key={computer.id}>{computer.label}</li>)}</ul>;
    }
    render(<Probe />);
    await act(async () => { await vi.advanceTimersByTimeAsync(2000); });
    expect(screen.getAllByRole("listitem").map((item) => item.textContent)).toEqual(["old-thinkpad"]);
  });
});
