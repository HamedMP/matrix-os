// @vitest-environment jsdom
import React from "react";
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { SectionError, SectionLoading, useSectionResource } from "../../../packages/ui/src/studio-section/index.js";
import { fixtureCall } from "../../../packages/ui/src/studio-section/fixture.js";

function Probe({ load }: { load: (signal: AbortSignal) => Promise<string> }) {
  const resource = useSectionResource(load, "probe");
  if (resource.status === "loading") return <SectionLoading slow={resource.slow} label="Loading probe" />;
  if (resource.status === "error" && resource.data === null) return <SectionError title="Probe unavailable" onRetry={resource.reload} />;
  return <p>{resource.data}{resource.status === "error" ? " (stale)" : ""}</p>;
}

afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

describe("studio-section kit", () => {
  // Fault: skeletons flash on fast loads (quality bar §8: show only after 150 ms).
  it("shows skeleton rows only after 150 ms", async () => {
    vi.useFakeTimers();
    let resolve: (value: string) => void = () => undefined;
    render(<Probe load={() => new Promise<string>((r) => { resolve = r; })} />);
    const status = screen.getByRole("status", { name: "Loading probe" });
    expect(status.children).toHaveLength(0);
    await act(async () => { vi.advanceTimersByTime(151); });
    expect(status.children.length).toBeGreaterThan(0);
    await act(async () => { resolve("ready"); });
    expect(screen.getByText("ready")).toBeTruthy();
  });

  it("shows Retry on a failure with nothing cached, and recovers on retry", async () => {
    let fail = true;
    render(<Probe load={() => (fail ? Promise.reject(new Error("down")) : Promise.resolve("back"))} />);
    expect(await screen.findByText("Probe unavailable")).toBeTruthy();
    fail = false;
    fireEvent.click(screen.getByRole("button", { name: "Retry" }));
    expect(await screen.findByText("back")).toBeTruthy();
  });

  it("fixture calls honor the error scenario and abort", async () => {
    await expect(fixtureCall({ scenario: "error" }, () => 1)).rejects.toThrow("unavailable");
    // Fault: a fixture write that throws (revision conflict) escapes as an uncaught exception.
    await expect(fixtureCall({}, () => { throw new Error("conflict"); })).rejects.toThrow("conflict");
    const controller = new AbortController();
    const pending = fixtureCall({ latencyMs: 1000 }, () => 1, controller.signal);
    controller.abort(new Error("aborted"));
    await expect(pending).rejects.toThrow("aborted");
    // Results are copies, so a component cannot mutate the fixture's state.
    const shared = { n: 1 };
    const copy = await fixtureCall({}, () => shared);
    copy.n = 2;
    expect(shared.n).toBe(1);
  });
});
