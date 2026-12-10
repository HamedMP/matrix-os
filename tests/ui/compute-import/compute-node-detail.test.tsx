// @vitest-environment jsdom
// Figma 3g.8 `3049:12637`: every computer row has a chevron that opens that computer's detail. For a paired
// matrix-node machine the detail shows its facts and the live readiness checks of 87.2. Faults caught: the
// chevron leads nowhere; readiness shows invented states; a failed readiness read hangs on a spinner.
import React from "react";
import { act, cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { ComputeNode, Readiness } from "@matrix-os/contracts/compute-nodes";
import { ComputeNodeDetailBody, computeNodeFacts, useComputeNodeRows } from "../../../packages/ui/src/compute-onboarding/index.js";

const NOW = Date.parse("2026-12-09T18:00:00.000Z");
function node(overrides: Partial<ComputeNode> = {}): ComputeNode {
  return {
    id: "b5e2bec4-6fae-4f86-ba9b-1349d98f9807", displayName: "old-thinkpad", os: "linux", osLabel: null, hardwareLabel: null, arch: "x86_64",
    footprint: "lightweight", transport: "ssh", latencyMs: null, profile: "standard", agentVersion: "0.1.0", updateAvailable: null,
    hasBrowser: false, keepAwakeOnAc: true, online: true, runningAgents: 0, reclaimableBytes: null,
    lastSeenAt: "2026-12-09T17:59:30.000Z", issues: [], revision: 1,
    capacity: {
      memory: { totalBytes: 134e9, availableBytes: 22e9, swapUsedBytes: 0 }, pressure: { kind: "linux_psi", someAvg10: 0.2 },
      pressureLevel: "ok", cpu: { cores: 32, load1m: 54.4 }, disk: { freeBytes: 608e9 },
      power: { onAc: true, batteryPct: null, lidInhibitActive: false }, maxConcurrentAgents: 4,
    },
    ...overrides,
  };
}
const readiness: Readiness = { nodeId: node().id, checks: [
  { id: "transport", label: "Transport", state: "running", detail: "Node reports SSH listening" },
  { id: "identity", label: "Non-root identity", state: "ok", detail: "Non-root · signed heartbeat" },
  { id: "engine", label: "Terminal engine", state: "running", detail: null },
  { id: "capacity", label: "Capacity stream", state: "ok", detail: "22.0 GB free" },
  { id: "power", label: "Power guard", state: "ok", detail: "On AC · lid guard inactive" },
] };

afterEach(cleanup);

describe("a paired computer's detail", () => {
  it("lists what the node reported, and nothing it did not", () => {
    expect(computeNodeFacts(node(), NOW)).toEqual([
      { label: "Connection", value: "SSH" },
      { label: "Agent", value: "matrix-node v0.1.0" },
      { label: "Platform", value: "Linux · x86_64" },
      { label: "Memory", value: "22 / 134 GB free" },
      { label: "CPU", value: "32 cores · load 54.4" },
      { label: "Disk", value: "608 GB free" },
      { label: "Last seen", value: "1m ago" },
    ]);
    const quiet = computeNodeFacts(node({ capacity: null, lastSeenAt: null, online: false }), NOW);
    expect(quiet.map((fact) => fact.label)).toEqual(["Connection", "Agent", "Platform", "Last seen"]);
    expect(quiet.at(-1)).toEqual({ label: "Last seen", value: "Never" });
  });

  it("shows the live readiness checks, and says when they couldn't be read", async () => {
    const readinessCall = vi.fn<(input: { nodeId: string }) => Promise<Readiness>>()
      .mockRejectedValueOnce(new Error("unavailable")).mockResolvedValueOnce(readiness);
    vi.spyOn(console, "warn").mockImplementation(() => undefined);
    render(<ComputeNodeDetailBody node={node()} client={{ readiness: readinessCall } as never} />);
    expect(await screen.findByText("Couldn't check readiness")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Retry" }));
    const list = await screen.findByRole("list", { name: "Readiness checks" });
    expect(within(list).getAllByRole("listitem")).toHaveLength(5);
    expect(within(list).getByText("Node reports SSH listening")).toBeTruthy();
    expect(readinessCall).toHaveBeenLastCalledWith({ nodeId: node().id }, expect.anything());
  });

  it("names reported issues with a way to their fixes", async () => {
    const { studioHost } = await import("../../../packages/ui/src/studio/registry/studio-host.js");
    const openSettings = vi.spyOn(studioHost.host, "openSettings").mockImplementation(() => undefined);
    render(<ComputeNodeDetailBody node={node({ issues: [{ kind: "nat_unreachable", message: "Router blocks SSH.", fixCommand: "matrix node tailscale on" }] })}
      client={{ readiness: async () => readiness } as never} />);
    expect(await screen.findByText("Router blocks SSH.")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "See fixes" }));
    expect(openSettings).toHaveBeenCalledWith("computer-diagnostics");
    openSettings.mockRestore();
  });

  it("opens from the row chevron and closes again", async () => {
    function Probe() {
      const { rows, selected, closeDetail } = useComputeNodeRows({ enabled: true, withDetail: true, client: () => ({ list: async () => [node()] } as never), now: () => NOW });
      return <>{selected ? <button type="button" onClick={closeDetail}>Detail of {selected.displayName}</button> : null}<ul>{rows}</ul></>;
    }
    render(<Probe />);
    fireEvent.click(await screen.findByRole("button", { name: "Open old-thinkpad" }));
    expect(screen.getByRole("button", { name: "Detail of old-thinkpad" })).toBeTruthy();
    await act(async () => { fireEvent.click(screen.getByRole("button", { name: "Detail of old-thinkpad" })); });
    expect(screen.queryByRole("button", { name: "Detail of old-thinkpad" })).toBeNull();
  });
});

// Review P2 (t1rq on e61e9ea921): a readiness probe slower than the refresh interval must still land, and a
// failing probe must not be retried at full rate (the Mission N-1 pattern).
describe("readiness refresh", () => {
  it("lets a slow readiness read land instead of aborting it on the next tick", async () => {
    vi.useFakeTimers();
    try {
      const readinessCall = vi.fn((_input: { nodeId: string }, options?: { signal?: AbortSignal }) => new Promise<Readiness>((resolve, reject) => {
        const timer = setTimeout(() => resolve(readiness), 20_000);
        options?.signal?.addEventListener("abort", () => { clearTimeout(timer); reject(new DOMException("aborted", "AbortError")); });
      }));
      render(<ComputeNodeDetailBody node={node()} client={{ readiness: readinessCall } as never} />);
      await act(async () => { await vi.advanceTimersByTimeAsync(21_000); });
      expect(screen.getByRole("list", { name: "Readiness checks" })).toBeTruthy();
      expect(readinessCall).toHaveBeenCalledTimes(1);
    } finally { vi.useRealTimers(); }
  });

  it("backs off while readiness keeps failing", async () => {
    vi.useFakeTimers();
    vi.spyOn(console, "warn").mockImplementation(() => undefined);
    try {
      const readinessCall = vi.fn(async () => { throw new Error("unavailable"); });
      render(<ComputeNodeDetailBody node={node()} client={{ readiness: readinessCall } as never} />);
      await act(async () => { await vi.advanceTimersByTimeAsync(60_000); });
      // A fixed 15 s rate would have read 5 times in a minute; backing off reads fewer.
      expect(readinessCall.mock.calls.length).toBeLessThan(5);
    } finally { vi.useRealTimers(); }
  });
});
