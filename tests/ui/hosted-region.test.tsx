// @vitest-environment jsdom
import React from "react";
import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { useHostedRegion, usePrimaryComputer } from "../../packages/ui/src/owned-computers/use-hosted-region";

afterEach(() => { cleanup(); vi.restoreAllMocks(); });

function Probe({ list }: { list: Parameters<typeof useHostedRegion>[0] }) {
  const region = useHostedRegion(list);
  return <p>{region ?? "none"}</p>;
}

function PrimaryProbe({ list }: { list: Parameters<typeof usePrimaryComputer>[0] }) {
  const primary = usePrimaryComputer(list);
  return <p>{primary.status}:{primary.status === "ready" ? `${primary.gatewayPath}|${primary.region ?? "-"}` : ""}</p>;
}

// WS-15 0d103c13bd: the Main computer's verified network zone comes from computers.list({includeHostedRegion:true})
// on the primary slot; it is never inferred. Faults: a region taken from an owned computer, or a failure shown as a region.
it("reads the primary computer's verified region, and nothing else", async () => {
  const list = vi.fn(async () => ({ items: [
    { runtimeSlot: "owned-0a1b2c3d", gatewayPath: "/vm/alice?runtime=owned-0a1b2c3d", hostedRegion: undefined },
    { runtimeSlot: "primary", gatewayPath: "/vm/alice", hostedRegion: "eu-central" as const },
  ] }));
  render(<Probe list={list} />);
  expect(await screen.findByText("eu-central")).toBeTruthy();
  expect(list).toHaveBeenCalledWith({ includeHostedRegion: true }, expect.objectContaining({ signal: expect.any(AbortSignal) }));
});

it("shows no region when the primary has none or the list fails", async () => {
  const { unmount } = render(<Probe list={async () => ({ items: [{ runtimeSlot: "primary", gatewayPath: "/vm/alice" }] })} />);
  expect(await screen.findByText("none")).toBeTruthy();
  unmount();
  vi.spyOn(console, "warn").mockImplementation(() => undefined);
  render(<Probe list={async () => { throw new Error("401"); }} />);
  expect(await screen.findByText("none")).toBeTruthy();
});

// WS-15 (3g.8 Defaults): Main must come from the owner's authorized inventory, never from the shell's current /vm path,
// which can be a preview or a second computer. Fault: Defaults read from or written to a non-primary runtime.
it("resolves the owner's primary gateway path from the inventory, or reports it unavailable", async () => {
  const { unmount } = render(<PrimaryProbe list={async () => ({ items: [
    { runtimeSlot: "preview", gatewayPath: "/vm/alice?runtime=preview" },
    { runtimeSlot: "primary", gatewayPath: "/vm/alice", hostedRegion: "us-east" as const },
  ] })} />);
  expect(await screen.findByText("ready:/vm/alice|us-east")).toBeTruthy();
  unmount();
  const missing = render(<PrimaryProbe list={async () => ({ items: [{ runtimeSlot: "preview", gatewayPath: "/vm/alice?runtime=preview" }] })} />);
  expect(await screen.findByText("unavailable:")).toBeTruthy();
  missing.unmount();
  vi.spyOn(console, "warn").mockImplementation(() => undefined);
  render(<PrimaryProbe list={async () => { throw new Error("401"); }} />);
  expect(await screen.findByText("unavailable:")).toBeTruthy();
});
