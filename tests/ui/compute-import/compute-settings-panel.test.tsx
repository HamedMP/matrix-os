// @vitest-environment jsdom
// Settings › Computers lists paired matrix-node machines (Figma 87.3 3381:231989) without going through a
// pairing first. Faults caught: the list is only reachable by finishing a pairing; Settings draws a second
// breadcrumb; the section shows while its flag is off.
import React from "react";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import { ComputeNodesSettingsPanel, createComputeNodesFixtureClient } from "../../../packages/ui/src/compute-onboarding/index.js";

afterEach(cleanup);

describe("Settings › Computers: compute nodes", () => {
  it("lists the paired machines at once, with Add leading into the wizard in place", async () => {
    const client = createComputeNodesFixtureClient({ latencyMs: 0 });
    const nodes = await client.list();
    render(<ComputeNodesSettingsPanel enabled client={client} />);
    expect(await screen.findByText(`Computers (${nodes.length})`)).toBeTruthy();
    expect(screen.getByText(nodes[0]!.displayName)).toBeTruthy();
    // Settings frames the page with its own breadcrumb.
    expect(screen.queryByRole("navigation", { name: "Breadcrumb" })).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: /Add/ }));
    expect(await screen.findByText("Add a computer")).toBeTruthy();
  });

  it("renders nothing while compute nodes are off", () => {
    const { container } = render(<ComputeNodesSettingsPanel enabled={false} client={createComputeNodesFixtureClient({ latencyMs: 0 })} />);
    expect(container.textContent).toBe("");
  });
});
