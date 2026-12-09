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
  const { rows } = useComputeNodeRows({ enabled, client: () => ({ list } as never), now: () => NOW, onOpen });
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

  it("renders nothing while loading or when off", async () => {
    const pending = render(<Probe list={() => new Promise(() => undefined)} />);
    expect(pending.container.querySelectorAll("li")).toHaveLength(0);
    pending.unmount();
    const list = vi.fn(async () => [node()]);
    render(<Probe enabled={false} list={list} />);
    await act(async () => { await Promise.resolve(); });
    expect(screen.queryAllByRole("listitem")).toHaveLength(0);
    expect(list).not.toHaveBeenCalled();
  });

  // Review nit 1 (t1rq): a failed first read says so quietly, with Retry, instead of rendering nothing.
  it("says when paired computers couldn't be loaded, and retries", async () => {
    vi.spyOn(console, "warn").mockImplementation(() => undefined);
    const list = vi.fn<() => Promise<ComputeNode[]>>().mockRejectedValueOnce(new Error("unavailable")).mockResolvedValueOnce([node()]);
    render(<Probe list={list} />);
    const row = await screen.findByRole("listitem");
    expect(within(row).getByText("Couldn't load paired computers")).toBeTruthy();
    fireEvent.click(within(row).getByRole("button", { name: "Retry" }));
    expect(await screen.findByText("old-thinkpad")).toBeTruthy();
    expect(list).toHaveBeenCalledTimes(2);
  });

  // Review nit 2 (t1rq): a node with something to fix stands out and names it.
  it("marks a node with issues as Needs you and names the first one", async () => {
    render(<Probe list={async () => [node({ issues: [{ kind: "nat_unreachable", message: "Router blocks SSH.", fixCommand: "matrix node tailscale on" }] })]} />);
    const row = await screen.findByRole("listitem");
    expect(within(row).getByText("Needs you")).toBeTruthy();
    expect(within(row).getByText("SSH · Router blocks SSH.")).toBeTruthy();
  });
});

// Review follow-up (t1rq on 9e704eddd1): the problem and its fix sit together. A Needs you row opens
// Settings › Add a computer at its Diagnostics step (deep link `computer-diagnostics`), no new tab path.
describe("Fix from a Needs you row", () => {
  it("opens the computer diagnostics deep link", async () => {
    const { studioHost } = await import("../../../packages/ui/src/studio/registry/studio-host.js");
    const openSettings = vi.spyOn(studioHost.host, "openSettings").mockImplementation(() => undefined);
    render(<Probe list={async () => [node({ issues: [{ kind: "nat_unreachable", message: "Router blocks SSH.", fixCommand: "matrix node tailscale on" }] })]} />);
    fireEvent.click(await screen.findByRole("button", { name: "Fix old-thinkpad" }));
    expect(openSettings).toHaveBeenCalledWith("computer-diagnostics");
    openSettings.mockRestore();
  });

  it("offers no Fix on a node without issues", async () => {
    render(<Probe list={async () => [node()]} />);
    await screen.findByRole("listitem");
    expect(screen.queryByRole("button", { name: /^Fix / })).toBeNull();
  });
});

describe("computer diagnostics deep link", () => {
  it("lands on Add a computer at its Diagnostics step", async () => {
    const { resolveSettingsDeepLink } = await import("../../../packages/ui/src/settings/section-redirects.js");
    const { computeStepForSettingsTab } = await import("../../../packages/ui/src/compute-onboarding/index.js");
    expect(resolveSettingsDeepLink("computer-diagnostics")).toEqual({ pageId: "add-computer", tab: "issues" });
    expect(computeStepForSettingsTab("issues")).toBe("issues");
    expect(computeStepForSettingsTab("computers")).toBe("computers");
    expect(computeStepForSettingsTab(undefined)).toBe("add");
    expect(computeStepForSettingsTab("anything-else")).toBe("add");
  });
});
