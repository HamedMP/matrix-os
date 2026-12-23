// @vitest-environment jsdom
import { cleanup, render, screen, waitFor } from "@testing-library/react";
import React from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import App from "../../operator-apps/free-capacity/src/App";
import {
  CAPACITY_SUMMARY_URL,
  describeCapacity,
  parseCapacitySummary,
  type CapacitySummary,
} from "../../operator-apps/free-capacity/src/capacity";

/**
 * Operator free capacity monitor (ENG-735). Faults detected: a malformed or
 * hostile platform answer rendered as numbers, the gauge and the "add a
 * second host" warning disagreeing with the platform's recommendation, and
 * a missing monitor config shown as an outage instead of setup steps.
 */

const summary: CapacitySummary = {
  maxRuntimes: 300,
  countedOwners: 37,
  running: 2,
  suspended: 33,
  previewsRunning: 1,
  hosts: [{ name: "metal-ams-1", status: "active", memoryCapacityMib: 524288, admissionCeilingMib: 491520, committedMib: 75776 }],
  committedMib: 75776,
  admissionCeilingMib: 491520,
  secondHostThreshold: 0.7,
  secondHostRecommended: false,
};

function installProxy(answer: () => Promise<unknown>) {
  const proxyFetch = vi.fn(answer);
  (window as unknown as { MatrixOS: unknown }).MatrixOS = { proxyFetch };
  return proxyFetch;
}

afterEach(() => {
  cleanup();
  delete (window as unknown as { MatrixOS?: unknown }).MatrixOS;
});

describe("capacity summary model", () => {
  it("accepts the platform summary and rejects anything else", () => {
    expect(parseCapacitySummary(summary)).toEqual(summary);
    for (const bad of [
      null, "x", {}, { ...summary, countedOwners: -1 }, { ...summary, maxRuntimes: "300" },
      { ...summary, hosts: [{ ...summary.hosts[0], name: "<img src=x>" }] },
      { ...summary, hosts: new Array(65).fill(summary.hosts[0]) },
      { ...summary, secondHostRecommended: "no" },
    ]) expect(parseCapacitySummary(bad)).toBeNull();
  });

  it("derives the gauge from committed memory and trusts the platform's recommendation", () => {
    expect(describeCapacity(summary)).toMatchObject({
      memoryPercent: 15, thresholdPercent: 70, ownerPercent: 12, level: "ok", addHost: false,
    });
    expect(describeCapacity({ ...summary, committedMib: 344064, secondHostRecommended: true }))
      .toMatchObject({ memoryPercent: 70, level: "add_host", addHost: true });
    expect(describeCapacity({ ...summary, committedMib: 300000 })).toMatchObject({ memoryPercent: 61, level: "watch" });
    expect(describeCapacity({ ...summary, hosts: [], admissionCeilingMib: 0, committedMib: 0, secondHostRecommended: true }))
      .toMatchObject({ memoryPercent: 100, addHost: true });
  });
});

describe("free capacity app", () => {
  it("polls the summary through the app proxy and shows the numbers", async () => {
    const proxyFetch = installProxy(async () => summary);
    render(<App />);
    expect(await screen.findByText("37 of 300")).toBeTruthy();
    expect(proxyFetch).toHaveBeenCalledWith(CAPACITY_SUMMARY_URL);
    expect(screen.getByText("metal-ams-1")).toBeTruthy();
    expect((screen.getByRole("meter", { name: "Committed host memory" }) as HTMLMeterElement).value).toBe(15);
    expect(screen.queryByText(/Add a second host/)).toBeNull();
  });

  it("warns clearly when the platform recommends a second host", async () => {
    installProxy(async () => ({ ...summary, committedMib: 360000, secondHostRecommended: true }));
    render(<App />);
    expect(await screen.findByText(/Add a second host/)).toBeTruthy();
  });

  it("shows setup steps when the monitor is not configured on this computer", async () => {
    // The real bridge rejects with a generic message and the gateway's status.
    installProxy(async () => { throw Object.assign(new Error("MatrixOS bridge fetch failed"), { status: 403 }); });
    render(<App />);
    expect(await screen.findByText(/free-capacity-monitor.json/)).toBeTruthy();
  });

  it("shows a generic error, not setup steps, when the platform refuses", async () => {
    installProxy(async () => { throw Object.assign(new Error("MatrixOS bridge fetch failed"), { status: 502 }); });
    render(<App />);
    await waitFor(() => expect(screen.getByRole("alert").textContent).toContain("Capacity data is unavailable."));
    expect(screen.queryByText(/free-capacity-monitor.json/)).toBeNull();
  });

  it("shows a generic error for a failed or malformed answer", async () => {
    installProxy(async () => ({ hacked: true }));
    render(<App />);
    await waitFor(() => expect(screen.getByRole("alert").textContent).toContain("Capacity data is unavailable."));
  });
});
