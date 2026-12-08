// @vitest-environment jsdom
import React from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import "@testing-library/jest-dom/vitest";
import type { FreeCapacity, WaitlistEntry } from "../../../packages/contracts/src/growth/index.js";
import { WaitlistCard } from "../../../packages/ui/src/growth/WaitlistCard.js";
import { createGrowthClient, GrowthClientError, type GrowthClient } from "../../../packages/ui/src/growth/growth-client.js";

/**
 * 81.1 WaitlistCard with the real derivation (spec 2793 R-WL-1..4). Faults
 * detected: a preselected use case, an invented ETA, an editable email, a
 * skeleton that flashes on fast loads, a non-pending Join, and Join enabled
 * offline.
 */
const FULL: FreeCapacity = {
  region: { id: "eu-de", label: "Europe" }, state: "full", wouldBePosition: 1284,
  eta: { kind: "band", band: "under_3_days", samples: 40 }, waitlistFull: false,
  accountEmail: "ava@example.com", computedAt: "2026-12-08T09:00:00.000Z",
};
const ENTRY: WaitlistEntry = {
  id: "8d3c2a52-5b7e-4f7e-9d2b-7c1f3a1d2e4f", region: { id: "eu-de", label: "Europe" }, useCase: "coding",
  status: "waiting", position: 1284, eta: FULL.eta, joinedAt: "2026-12-08T09:00:00.000Z",
};

function fakeClient(overrides: Partial<GrowthClient> = {}): GrowthClient {
  return {
    getFreeCapacity: vi.fn(async () => FULL),
    getMyWaitlist: vi.fn(async () => ({ entries: [] })),
    joinWaitlist: vi.fn(async () => ENTRY),
    leaveWaitlist: vi.fn(async () => undefined),
    ...overrides,
  };
}

afterEach(() => { cleanup(); vi.useRealTimers(); });

describe("WaitlistCard (81.1)", () => {
  it("shows the position, ETA band and the read-only verified email", async () => {
    render(<WaitlistCard client={fakeClient()} />);
    expect(await screen.findByText("You would be #1,284")).toBeInTheDocument();
    expect(screen.getByText("Usually under 3 days · Europe")).toBeInTheDocument();
    const email = screen.getByLabelText("Email") as HTMLInputElement;
    expect(email.value).toBe("ava@example.com");
    expect(email.readOnly).toBe(true);
  });

  it("says \"We'll let you know\" without enough samples, never a number (invites are in-app, not email)", async () => {
    render(<WaitlistCard client={fakeClient({ getFreeCapacity: vi.fn(async () => ({ ...FULL, eta: { kind: "email" as const } })) })} />);
    expect(await screen.findByText("We'll let you know")).toBeInTheDocument();
    expect(document.body.textContent).not.toMatch(/email you/i);
    expect(screen.queryByText(/Usually/)).not.toBeInTheDocument();
  });

  it("has no preselected use case, so Join stays disabled until one is chosen", async () => {
    render(<WaitlistCard client={fakeClient()} />);
    await screen.findByText("You would be #1,284");
    expect(screen.getByText("Choose one")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Join the waitlist" })).toBeDisabled();
  });

  it("renders nothing for an open region", async () => {
    const client = fakeClient({ getFreeCapacity: vi.fn(async () => ({ ...FULL, state: "open" as const, wouldBePosition: undefined })) });
    const { container } = render(<WaitlistCard client={client} />);
    await waitFor(() => expect(client.getMyWaitlist).toHaveBeenCalled());
    await waitFor(() => expect(container.querySelector("[data-testid=growth-waitlist-card]")).toBeNull());
  });

  it("shows the joined state for an owner already on the list", async () => {
    render(<WaitlistCard client={fakeClient({ getMyWaitlist: vi.fn(async () => ({ entries: [ENTRY] })) })} />);
    expect(await screen.findByText("You're on the list")).toBeInTheDocument();
    expect(screen.getByText("You're #1,284")).toBeInTheDocument();
  });

  it.each(["focus", "reconnect", "poll"])("refreshes the open joined card on %s and stops polling after invitation", async (trigger) => {
    vi.useFakeTimers();
    const hold = { state: "held" as const, region: ENTRY.region, sleepAfterMinutes: 360,
      expiresAt: new Date(Date.now() + 86_400_000).toISOString() };
    const getMyWaitlist = vi.fn().mockResolvedValueOnce({ entries: [ENTRY] })
      .mockResolvedValue({ entries: [{ ...ENTRY, status: "invited", hold }] });
    render(<WaitlistCard client={fakeClient({ getMyWaitlist })} />);
    await act(async () => {});
    expect(screen.getByText("You're on the list")).toBeInTheDocument();
    if (trigger === "focus") await act(async () => { window.dispatchEvent(new Event("focus")); });
    if (trigger === "reconnect") {
      vi.spyOn(navigator, "onLine", "get").mockReturnValue(false);
      await act(async () => { window.dispatchEvent(new Event("offline")); });
      vi.spyOn(navigator, "onLine", "get").mockReturnValue(true);
      await act(async () => { window.dispatchEvent(new Event("online")); });
      vi.restoreAllMocks();
    }
    if (trigger === "poll") await act(async () => { await vi.advanceTimersByTimeAsync(60_000); });
    expect(screen.getByTestId("growth-claim-card")).toBeInTheDocument();
    await act(async () => { await vi.advanceTimersByTimeAsync(120_000); });
    expect(getMyWaitlist).toHaveBeenCalledTimes(2);
  });

  it("shows a generic error with Retry, and Retry reloads", async () => {
    const getFreeCapacity = vi.fn()
      .mockRejectedValueOnce(new GrowthClientError("unavailable"))
      .mockResolvedValue(FULL);
    render(<WaitlistCard client={fakeClient({ getFreeCapacity })} />);
    expect(await screen.findByRole("alert")).toHaveTextContent("Capacity is unavailable right now. Try again.");
    fireEvent.click(screen.getByRole("button", { name: "Retry" }));
    expect(await screen.findByText("You would be #1,284")).toBeInTheDocument();
  });

  it("does not flash the skeleton on a fast load but shows it after 150 ms", async () => {
    vi.useFakeTimers();
    let resolve!: (value: FreeCapacity) => void;
    const slow = fakeClient({ getFreeCapacity: vi.fn(() => new Promise<FreeCapacity>((done) => { resolve = done; })) });
    render(<WaitlistCard client={slow} />);
    await act(async () => { vi.advanceTimersByTime(100); });
    expect(screen.queryByTestId("growth-waitlist-skeleton")).not.toBeInTheDocument();
    await act(async () => { vi.advanceTimersByTime(60); });
    expect(screen.getByTestId("growth-waitlist-skeleton")).toBeInTheDocument();
    await act(async () => { resolve(FULL); });
    expect(screen.queryByTestId("growth-waitlist-skeleton")).not.toBeInTheDocument();
  });

  it("offers the own-machine and Starter paths", async () => {
    const own = vi.fn();
    const starter = vi.fn();
    render(<WaitlistCard client={fakeClient()} onStartOwnMachines={own} onUpgradeStarter={starter} />);
    fireEvent.click(await screen.findByRole("button", { name: "Start now on your own machines · free" }));
    fireEvent.click(screen.getByRole("button", { name: "Skip the line with Starter · $20/month, always on" }));
    expect(own).toHaveBeenCalledTimes(1);
    expect(starter).toHaveBeenCalledTimes(1);
  });
});

describe("growth client (swarm stub)", () => {
  it("parses responses with the contract and maps errors to stable codes", async () => {
    const fetchImpl = vi.fn(async (url: string | URL | Request) => {
      if (String(url).includes("free-capacity")) return new Response(JSON.stringify(FULL), { status: 200 });
      return new Response(JSON.stringify({ code: "email_unverified", error: "x" }), { status: 403 });
    }) as unknown as typeof fetch;
    const client = createGrowthClient({ fetchImpl });
    expect(await client.getFreeCapacity()).toEqual(FULL);
    await expect(client.joinWaitlist({ region: "eu-de", useCase: "coding" })).rejects.toMatchObject({ code: "email_unverified" });
  });

  it("treats an unknown error code or malformed body as unavailable", async () => {
    const fetchImpl = vi.fn(async () => new Response(JSON.stringify({ code: "pg_error: relation" }), { status: 500 })) as unknown as typeof fetch;
    await expect(createGrowthClient({ fetchImpl }).getMyWaitlist()).rejects.toMatchObject({ code: "unavailable" });
    const bad = vi.fn(async () => new Response(JSON.stringify({ entries: [{ id: 1 }] }), { status: 200 })) as unknown as typeof fetch;
    await expect(createGrowthClient({ fetchImpl: bad }).getMyWaitlist()).rejects.toMatchObject({ code: "unavailable" });
  });
});

describe("WaitlistCard region changes", () => {
  it("drops the previous region's position at once when the region changes", async () => {
    let resolveSecond!: (value: FreeCapacity) => void;
    const getFreeCapacity = vi.fn()
      .mockResolvedValueOnce(FULL)
      .mockImplementationOnce(() => new Promise<FreeCapacity>((done) => { resolveSecond = done; }));
    const client = fakeClient({ getFreeCapacity });
    const { rerender } = render(<WaitlistCard client={client} region="eu-de" />);
    expect(await screen.findByText("You would be #1,284")).toBeInTheDocument();
    rerender(<WaitlistCard client={client} region="us-east" />);
    expect(screen.queryByText("You would be #1,284")).not.toBeInTheDocument();
    await act(async () => { resolveSecond({ ...FULL, region: { id: "us-east", label: "US East" }, wouldBePosition: 7 }); });
    expect(await screen.findByText("You would be #7")).toBeInTheDocument();
  });
});
