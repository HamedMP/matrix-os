// @vitest-environment jsdom
// Outcome: Web Studio has the Computers page (surface parity with Electron) and offers only what Web can add.
// Faults detected: the surface missing on Web; SSH/WSL offered on Web without a local engine; Add opening the wrong page;
// the page counting only Main while the sidebar lists the paired node (fid-harness on QA 9531bafebe).
import React from "react";
import "@testing-library/jest-dom/vitest";
import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { createComputeNodesFixtureClient } from "../../packages/ui/src/compute-onboarding/index.js";

const flags = new Set<string>();
vi.mock("@/components/studio/use-shell-studio-flags", async (load) => ({
  ...(await load<object>()),
  useShellFlagLookup: () => (flag: string) => flags.has(flag),
}));
const fixture = createComputeNodesFixtureClient();
vi.mock("../../packages/ui/src/compute-onboarding/default-client.js", async (load) => ({
  ...(await load<object>()),
  computeNodesClient: () => fixture,
}));

const { studioCommands, studioHost, tabSurfaces } = await import("@matrix-os/ui/studio");
const { useConnectionHealth } = await import("../../shell/src/hooks/useConnectionHealth");
await import("../../shell/src/components/studio/studio-registrations");
const { WebComputersPage } = await import("../../shell/src/components/studio/WebComputersPage");

afterEach(() => { cleanup(); flags.clear(); });

it("opens the selected Web computer's Import chats settings from the growth palette command", () => {
  const command = studioCommands.get("growth-import-chats");
  expect(command?.title).toBe("Import chats");
  expect(command?.flag).toBe("studio_v2_growth");
  const openSettings = vi.fn();
  const unbind = studioHost.bind({ openTab: vi.fn(), openSettings });
  try {
    command!.run();
    expect(openSettings).toHaveBeenCalledExactlyOnceWith("chat-import");
  } finally {
    unbind();
  }
});

describe("Web Computers page", () => {
  it("is registered as the __computers__ surface", () => {
    expect(tabSurfaces.get("computers")?.component).toBe(WebComputersPage);
  });

  it("lists the Main computer and offers only a Matrix computer, opening Billing", () => {
    useConnectionHealth.setState({ state: "connected" });
    const openSettings = vi.fn();
    const unbind = studioHost.bind({ openTab: vi.fn(), openSettings });
    render(<WebComputersPage tabId="t" tabRef={{ kind: "builtin", computerId: "computer:primary", path: "__computers__" }} active />);
    expect(screen.getByRole("region", { name: "Main computer" })).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: /Add a computer/ }));
    const list = screen.getByRole("list", { name: "Add a computer" });
    expect(within(list).getAllByRole("button")).toHaveLength(1);
    fireEvent.click(within(list).getByRole("button", { name: /Matrix computer/ }));
    expect(openSettings).toHaveBeenCalledWith("billing");
    unbind();
  });

  it("lists the paired nodes the sidebar lists, from the same source and behind the same flag", async () => {
    useConnectionHealth.setState({ state: "connected" });
    const nodes = await fixture.list();
    expect(nodes.length).toBeGreaterThan(0);
    const ref = { kind: "builtin" as const, computerId: "computer:primary", path: "__computers__" };
    const { unmount } = render(<WebComputersPage tabId="t" tabRef={ref} active />);
    expect(screen.queryByRole("region", { name: nodes[0]!.displayName })).toBeNull();
    unmount();
    flags.add("studio_v2_compute_nodes");
    render(<WebComputersPage tabId="t" tabRef={ref} active />);
    for (const node of nodes) expect(await screen.findByRole("region", { name: node.displayName })).toBeInTheDocument();
    expect(screen.getByRole("region", { name: "Main computer" })).toBeInTheDocument();
  });
});
