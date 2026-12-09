// @vitest-environment jsdom
import React from "react";
import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { useHostedRegion } from "../../packages/ui/src/owned-computers/use-hosted-region";

afterEach(() => { cleanup(); vi.restoreAllMocks(); });

function Probe({ list }: { list: Parameters<typeof useHostedRegion>[0] }) {
  const region = useHostedRegion(list);
  return <p>{region ?? "none"}</p>;
}

// WS-15 0d103c13bd: the Main computer's verified network zone comes from computers.list({includeHostedRegion:true})
// on the primary slot; it is never inferred. Faults: a region taken from an owned computer, or a failure shown as a region.
it("reads the primary computer's verified region, and nothing else", async () => {
  const list = vi.fn(async () => ({ items: [
    { runtimeSlot: "owned-0a1b2c3d", hostedRegion: undefined },
    { runtimeSlot: "primary", hostedRegion: "eu-central" as const },
  ] }));
  render(<Probe list={list} />);
  expect(await screen.findByText("eu-central")).toBeTruthy();
  expect(list).toHaveBeenCalledWith({ includeHostedRegion: true }, expect.objectContaining({ signal: expect.any(AbortSignal) }));
});

it("shows no region when the primary has none or the list fails", async () => {
  const { unmount } = render(<Probe list={async () => ({ items: [{ runtimeSlot: "primary" }] })} />);
  expect(await screen.findByText("none")).toBeTruthy();
  unmount();
  vi.spyOn(console, "warn").mockImplementation(() => undefined);
  render(<Probe list={async () => { throw new Error("401"); }} />);
  expect(await screen.findByText("none")).toBeTruthy();
});
