// @vitest-environment jsdom
import React from "react";
import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import type { PrivateNetworkClient, PrivateNetworkStatus } from "../../packages/ui/src/private-network/client";
import { ThisComputerCard } from "../../packages/ui/src/agents-providers/ThisComputerCard";

// Figma 93.6 'This Mac' (t14m): titled with the computer's name; 'Reach from my devices' is the private network
// (spec 2701: on = connected, turning it on starts the connect flow, off disconnects after a confirm); 'Use my home
// folder' is disabled 'Not available yet' until WS-15's contract. Faults: a switch that lies about the network; a
// silent disconnect; a home-folder switch with nothing behind it.
afterEach(cleanup);

const status = (over: Partial<PrivateNetworkStatus> = {}): PrivateNetworkStatus => ({
  supported: true, accessMode: "tailscale", state: "stopped", loginUrl: null, tailnet: null, machine: null, viaPrivateNetwork: false, ...over,
});
function client(initial: PrivateNetworkStatus, after: PrivateNetworkStatus = initial): PrivateNetworkClient {
  return {
    status: vi.fn(async () => initial), connect: vi.fn(async () => after), disconnect: vi.fn(async () => after),
    machines: vi.fn(), createJoinCode: vi.fn(), removeMachine: vi.fn(),
  } as unknown as PrivateNetworkClient;
}

it("titles the card with the computer and shows both rows as drawn", async () => {
  render(<ThisComputerCard name="This Mac" privateNetwork={client(status())} />);
  const card = screen.getByRole("region", { name: "This Mac" });
  expect(card.textContent).toContain("Use my home folder");
  expect(card.textContent).toContain("Keeps ~/.claude and ~/.codex logins working");
  expect(card.textContent).toContain("Reach from my devices");
  expect(card.textContent).toContain("Private network only. Never the open LAN.");
  const home = within(card).getByRole("switch", { name: "Use my home folder" });
  expect(home.hasAttribute("disabled")).toBe(true);
  expect(card.textContent).toContain("Not available yet");
  const reach = await within(card).findByRole("switch", { name: "Reach from my devices" });
  await vi.waitFor(() => expect(reach.hasAttribute("disabled")).toBe(false));
  expect(reach.getAttribute("aria-checked")).toBe("false");
});

it("connects when turned on and offers the sign-in link when the network asks for it", async () => {
  const net = client(status(), status({ state: "needs-login", loginUrl: "https://login.tailscale.com/a/abc" }));
  render(<ThisComputerCard name="This Mac" privateNetwork={net} />);
  const reach = await screen.findByRole("switch", { name: "Reach from my devices" });
  await vi.waitFor(() => expect(reach.hasAttribute("disabled")).toBe(false));
  fireEvent.click(reach);
  await vi.waitFor(() => expect(net.connect).toHaveBeenCalled());
  const link = await screen.findByRole("link", { name: "Finish signing in" });
  expect(link.getAttribute("href")).toBe("https://login.tailscale.com/a/abc");
});

it("asks before disconnecting", async () => {
  const net = client(status({ state: "connected" }), status({ state: "stopped" }));
  render(<ThisComputerCard name="Matrix computer" privateNetwork={net} />);
  const reach = await screen.findByRole("switch", { name: "Reach from my devices" });
  await vi.waitFor(() => expect(reach.getAttribute("aria-checked")).toBe("true"));
  fireEvent.click(reach);
  expect(net.disconnect).not.toHaveBeenCalled();
  fireEvent.click(screen.getByRole("button", { name: "Turn off" }));
  await vi.waitFor(() => expect(net.disconnect).toHaveBeenCalled());
  await vi.waitFor(() => expect(screen.getByRole("switch", { name: "Reach from my devices" }).getAttribute("aria-checked")).toBe("false"));
});

it("keeps the switch off and explains where the private network isn't available", async () => {
  render(<ThisComputerCard name="This Mac" privateNetwork={client(status({ supported: false, state: "unsupported" }))} />);
  const reach = screen.getByRole("switch", { name: "Reach from my devices" });
  await vi.waitFor(() => expect(screen.getByRole("region", { name: "This Mac" }).textContent).toContain("Not available on this computer"));
  expect(reach.hasAttribute("disabled")).toBe(true);
});
