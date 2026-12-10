// @vitest-environment jsdom
import React from "react";
import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import type { PrivateNetworkClient, PrivateNetworkStatus } from "../../packages/ui/src/private-network/client";
import { createHarnessHomeClient, ThisComputerCard } from "../../packages/ui/src/agents-providers/ThisComputerCard";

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

// WS-15 harness-home contract (requests/ws15-93.6-native-harness-home.md): GET/PUT /api/studio/harness-home on the
// bound computer (the binding adds the expected target); while supported is false the row stays disabled 'Not
// available yet' (t14m); a 409 re-reads. Faults: a switch the computer can't honour; a stale write kept on screen.
function homeBinding(responses: Response[]) {
  const request = vi.fn(async () => responses.shift() ?? new Response(null, { status: 500 }));
  return { request } as unknown as import("../../packages/ui/src/computers/computer-binding").ComputerBinding & { request: typeof request };
}

it("binds Use my home folder where the computer supports it", async () => {
  const binding = homeBinding([
    Response.json({ revision: 2, supported: true, useMyHomeFolder: false }),
    Response.json({ revision: 3, supported: true, useMyHomeFolder: true }),
  ]);
  render(<ThisComputerCard name="This Mac" privateNetwork={null} harnessHome={createHarnessHomeClient(binding)} />);
  const home = screen.getByRole("switch", { name: "Use my home folder" });
  await vi.waitFor(() => expect(home.hasAttribute("disabled")).toBe(false));
  expect(screen.queryByText("Not available yet")).toBeNull();
  fireEvent.click(home);
  await vi.waitFor(() => expect(screen.getByRole("switch", { name: "Use my home folder" }).getAttribute("aria-checked")).toBe("true"));
  expect(binding.request).toHaveBeenLastCalledWith("/api/studio/harness-home", expect.objectContaining({ method: "PUT", body: { baseRevision: 2, useMyHomeFolder: true } }));
});

it("keeps Use my home folder disabled while unsupported, and re-reads after a conflict", async () => {
  vi.spyOn(console, "warn").mockImplementation(() => undefined);
  const unsupported = homeBinding([Response.json({ revision: 1, supported: false, useMyHomeFolder: false })]);
  render(<ThisComputerCard name="This Mac" privateNetwork={null} harnessHome={createHarnessHomeClient(unsupported)} />);
  await vi.waitFor(() => expect(unsupported.request).toHaveBeenCalled());
  expect(screen.getByRole("switch", { name: "Use my home folder" }).hasAttribute("disabled")).toBe(true);
  expect(screen.getByText("Not available yet")).toBeTruthy();
  cleanup();
  const conflict = homeBinding([
    Response.json({ revision: 2, supported: true, useMyHomeFolder: false }),
    Response.json({ error: "revision_conflict" }, { status: 409 }),
    Response.json({ revision: 4, supported: true, useMyHomeFolder: false }),
  ]);
  render(<ThisComputerCard name="This Mac" privateNetwork={null} harnessHome={createHarnessHomeClient(conflict)} />);
  const home = screen.getByRole("switch", { name: "Use my home folder" });
  await vi.waitFor(() => expect(home.hasAttribute("disabled")).toBe(false));
  fireEvent.click(home);
  await vi.waitFor(() => expect(conflict.request).toHaveBeenCalledTimes(3));
  expect(screen.getByRole("switch", { name: "Use my home folder" }).getAttribute("aria-checked")).toBe("false");
  expect(screen.getByText("Changed elsewhere. Showing the current setting.")).toBeTruthy();
});

// QA 9d3d279865: a status read that fails is not a failed action; it reads as a neutral reason, not a red error.
it("explains an unreachable private network without an error", async () => {
  vi.spyOn(console, "warn").mockImplementation(() => undefined);
  const net = client(status());
  (net.status as ReturnType<typeof vi.fn>).mockRejectedValue(new Error("down"));
  render(<ThisComputerCard name="This Mac" privateNetwork={net} />);
  await vi.waitFor(() => expect(screen.getByText("The private network isn't answering. Try again later.")).toBeTruthy());
  expect(screen.queryByRole("alert")).toBeNull();
  expect(screen.getByRole("switch", { name: "Reach from my devices" }).hasAttribute("disabled")).toBe(true);
});

it("keeps the switch off and explains where the private network isn't available", async () => {
  render(<ThisComputerCard name="This Mac" privateNetwork={client(status({ supported: false, state: "unsupported" }))} />);
  const reach = screen.getByRole("switch", { name: "Reach from my devices" });
  await vi.waitFor(() => expect(screen.getByRole("region", { name: "This Mac" }).textContent).toContain("Not available on this computer"));
  expect(reach.hasAttribute("disabled")).toBe(true);
});

// Lead qa18 nit (WS-15 requests/ws15-93.6-native-harness-home.md): a hosted Main computer doesn't support the home
// folder by design, so 'Not available yet' wrongly suggests it's coming. Fault: promising a feature that won't come.
it("says 'Not available on this computer' on a hosted Main computer, 'Not available yet' elsewhere", async () => {
  vi.spyOn(console, "warn").mockImplementation(() => undefined);
  const hosted = homeBinding([Response.json({ revision: 1, supported: false, useMyHomeFolder: false })]);
  render(<ThisComputerCard name="Main computer" hosted privateNetwork={null} harnessHome={createHarnessHomeClient(hosted)} />);
  await vi.waitFor(() => expect(hosted.request).toHaveBeenCalled());
  expect(screen.getByText("Not available on this computer")).toBeTruthy();
  expect(screen.queryByText("Not available yet")).toBeNull();
  expect(screen.getByRole("switch", { name: "Use my home folder" }).hasAttribute("disabled")).toBe(true);
});

// Lead #14d (QA Laptop): the card read 'This computer' for a remote owned computer. 'This computer' is only the
// machine the app runs on; the hosted primary is 'Main computer'; any other computer shows its own name through the
// identity store (the one display name), defaulting to its inventory label. Fault: a remote computer called 'This'.
it("titles the card with the computer's own name, and 'This computer' only for the local machine", async () => {
  const { computerCardName, computerCardId } = await import("../../packages/ui/src/agents-providers/ThisComputerCard");
  expect(computerCardName({ local: true, runtimeSlot: "owned-1a2b3c4d", label: "QA Laptop" })).toBe("This computer");
  expect(computerCardId({ local: true, runtimeSlot: "owned-1a2b3c4d" })).toBeNull();
  expect(computerCardName({ local: false, runtimeSlot: "primary" })).toBe("Main computer");
  expect(computerCardName({ local: false, runtimeSlot: "owned-1a2b3c4d", label: "QA Laptop" })).toBe("QA Laptop");
  expect(computerCardId({ local: false, runtimeSlot: "owned-1a2b3c4d" })).toBe("computer:owned-1a2b3c4d");
  render(<ThisComputerCard name="QA Laptop" computerId="computer:owned-1a2b3c4d" privateNetwork={null} />);
  expect(screen.getByRole("region", { name: "QA Laptop" })).toBeTruthy();
  expect(screen.queryByText("This computer")).toBeNull();
});
