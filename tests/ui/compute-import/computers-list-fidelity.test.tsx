// @vitest-environment jsdom
// Figma 87.3 `3381:231989` (integration lead's QA receipt, 17e4ab029c): a real platform node read only "Free" under
// its name, the card actions were filled buttons, and inside Settings the list had no "Settings / Computers" trail.
import React from "react";
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { ComputeNodesClient } from "@matrix-os/client";
import type { ComputeNode } from "@matrix-os/contracts/compute-nodes";
import { ComputeNodesList, createComputeNodesFixtureClient } from "../../../packages/ui/src/compute-onboarding/index.js";

const fixture = createComputeNodesFixtureClient();
vi.mock("../../../packages/ui/src/compute-onboarding/default-client.js", async (load) => ({
  ...(await load<object>()),
  computeNodesClient: () => fixture,
}));
const { AddComputerSettingsPage } = await import("../../../packages/ui/src/compute-onboarding/surfaces.js");

afterEach(cleanup);

/** What the platform projection sends today: the OS family it observed, no version, machine type or latency. */
async function platformNode(): Promise<ComputeNode> {
  const [first] = await fixture.list();
  return { ...first!, os: "linux", osLabel: null, hardwareLabel: null, latencyMs: null, transport: "ssh" };
}
function clientWith(node: ComputeNode): ComputeNodesClient {
  return { ...fixture, list: async () => [node] };
}

describe("Computers list (87.3) from real platform data", () => {
  it("names the observed OS family when the node reported no version", async () => {
    render(<ComputeNodesList client={clientWith(await platformNode())} />);
    const card = await screen.findByTestId("compute-node");
    expect(within(card).getByText("Linux · Free")).toBeTruthy();
    // No measured latency: the chip shows the transport alone rather than an invented number.
    expect(within(card).getByText("SSH (ed25519)")).toBeTruthy();
  });

  it("keeps the reported version and machine type when the node sends them", async () => {
    render(<ComputeNodesList client={clientWith({ ...(await platformNode()), osLabel: "Ubuntu 24.04", hardwareLabel: "Laptop", latencyMs: 18 })} />);
    const card = await screen.findByTestId("compute-node");
    expect(within(card).getByText("Ubuntu 24.04 · Laptop · Free")).toBeTruthy();
    expect(within(card).getByText("SSH (ed25519) · 18 ms")).toBeTruthy();
  });

  it("draws Configure, Update and Remove as outlined buttons", async () => {
    render(<ComputeNodesList client={clientWith(await platformNode())} />);
    const card = await screen.findByTestId("compute-node");
    for (const name of ["Configure", "Update", "Remove"]) {
      expect(within(card).getByRole("button", { name }).getAttribute("data-variant")).toBe("outline");
    }
  });
});

// Integration lead (87.3 call A): inside Settings the computer list is Settings › Computers (3g.8), so a screen
// never shows two locations (header "Add a computer", trail "Settings / Computers").
describe("Settings › Add a computer hands the computer list to Settings › Computers", () => {
  it("opens Settings › Computers from 'Your computers' instead of drawing the list under Add a computer", async () => {
    const onNavigate = vi.fn();
    render(<AddComputerSettingsPage context={{}} onNavigate={onNavigate} />);
    await screen.findByRole("heading", { name: "Add a computer" });
    expect(screen.queryByRole("navigation", { name: "Breadcrumb" })).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Your computers" }));
    expect(onNavigate).toHaveBeenCalledExactlyOnceWith("runtime");
    expect(screen.queryByText(/^Computers \(/)).toBeNull();
  });

  it("sends an old 'computers' deep link to Settings › Computers", async () => {
    const onNavigate = vi.fn();
    render(<AddComputerSettingsPage context={{}} tab="computers" onNavigate={onNavigate} />);
    // Nothing of the Add step flashes while it hands over (t1rq).
    expect(screen.queryByRole("heading", { name: "Add a computer" })).toBeNull();
    await waitFor(() => expect(onNavigate).toHaveBeenCalledExactlyOnceWith("runtime"));
    expect(screen.queryByRole("heading", { name: "Add a computer" })).toBeNull();
  });

  it("names its later steps under Add a computer, as the Settings header does", async () => {
    const onNavigate = vi.fn();
    render(<AddComputerSettingsPage context={{}} tab="issues" onNavigate={onNavigate} />);
    await waitFor(() => expect(screen.getByRole("navigation", { name: "Breadcrumb" }).textContent).toBe("Settings / Add a computer / Diagnostics"));
    expect(onNavigate).not.toHaveBeenCalled();
  });
});
