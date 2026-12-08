// @vitest-environment jsdom
import React from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import "@testing-library/jest-dom/vitest";
import type { HoldView, WaitlistEntry } from "../../../packages/contracts/src/growth/index.js";
import { ClaimHoldCard } from "../../../packages/ui/src/growth/ClaimHoldCard.js";
import { WaitlistCard } from "../../../packages/ui/src/growth/WaitlistCard.js";
import { GrowthClientError, type GrowthClient } from "../../../packages/ui/src/growth/growth-client.js";

/**
 * 81.2 ClaimHoldCard (spec 2793 R-WL-6, R-WL-7). Faults detected: a countdown
 * not derived from `expiresAt`, an optimistic claim, an expired hold that still
 * offers Claim, and an invited owner who never sees the claim in-app.
 */
const NOW = Date.parse("2026-12-08T09:00:00.000Z");
const HOLD: HoldView = {
  region: { id: "eu-de", label: "Europe" }, state: "held",
  expiresAt: new Date(NOW + (47 * 60 + 12) * 60_000).toISOString(), starterCreditMicrousd: 5_000_000, sleepAfterMinutes: 360,
};

function client(overrides: Partial<GrowthClient> = {}): GrowthClient {
  return {
    getFreeCapacity: vi.fn(), getMyWaitlist: vi.fn(), joinWaitlist: vi.fn(), leaveWaitlist: vi.fn(), getHold: vi.fn(),
    claimHold: vi.fn(async () => ({ state: "claimed" as const, region: "eu-de", next: "provision_free" as const })),
    ...overrides,
  };
}

afterEach(() => { cleanup(); vi.useRealTimers(); });

describe("ClaimHoldCard (81.2)", () => {
  it("shows the countdown from expiresAt, the region, starter credit and sleep threshold", () => {
    render(<ClaimHoldCard client={client()} hold={HOLD} claim={{ region: "eu-de" }} onClaimed={vi.fn()} now={() => NOW} />);
    expect(screen.getByText("Held for you for 47 h 12 min")).toBeInTheDocument();
    expect(screen.getByText(/in Europe with \$5 of starter AI credit/)).toBeInTheDocument();
    expect(screen.getByText(/sleep after 6 hours idle/)).toBeInTheDocument();
  });

  it("keeps a completed computer out of setup when Continue is revalidated", async () => {
    const onClaimed = vi.fn();
    const claimHold = vi.fn().mockRejectedValue(new GrowthClientError("hold_used"));
    render(<ClaimHoldCard client={client({ claimHold })} hold={{ ...HOLD, state: "claimed" }}
      claim={{ region: "eu-de" }} onClaimed={onClaimed} now={() => NOW} />);
    fireEvent.click(screen.getByRole("button", { name: "Continue setup" }));
    expect(await screen.findByText("Your free computer is ready")).toBeInTheDocument();
    expect(onClaimed).not.toHaveBeenCalled();
    expect(screen.queryByRole("button")).toBeNull();
  });

  it("shows a non-hour sleep threshold exactly", () => {
    render(<ClaimHoldCard client={client()} hold={{ ...HOLD, sleepAfterMinutes: 90 }}
      claim={{ region: "eu-de" }} onClaimed={vi.fn()} now={() => NOW} />);
    expect(screen.getByText(/sleep after 1 hour 30 minutes idle/)).toBeInTheDocument();
  });

  it("omits the credit clause without a campaign amount", () => {
    const { starterCreditMicrousd: _omit, ...hold } = HOLD;
    void _omit;
    render(<ClaimHoldCard client={client()} hold={hold} claim={{ region: "eu-de" }} onClaimed={vi.fn()} now={() => NOW} />);
    expect(screen.queryByText(/starter AI credit/)).not.toBeInTheDocument();
  });

  it("claims with a pending state and hands over only after the platform confirms", async () => {
    let resolve!: () => void;
    const claimHold = vi.fn(() => new Promise<{ state: "claimed"; region: string; next: "provision_free" }>((done) => {
      resolve = () => done({ state: "claimed", region: "eu-de", next: "provision_free" });
    }));
    const onClaimed = vi.fn();
    render(<ClaimHoldCard client={client({ claimHold })} hold={HOLD} claim={{ region: "eu-de" }} onClaimed={onClaimed} now={() => NOW} />);
    fireEvent.click(screen.getByRole("button", { name: "Claim my computer" }));
    expect(screen.getByRole("button", { name: "Claiming…" })).toBeDisabled();
    expect(onClaimed).not.toHaveBeenCalled();
    await act(async () => { resolve(); });
    expect(onClaimed).toHaveBeenCalledWith({ state: "claimed", region: "eu-de", next: "provision_free" });
  });

  it("turns into Join again when the platform says the hold expired", async () => {
    const onJoinAgain = vi.fn();
    const claimHold = vi.fn(async () => { throw new GrowthClientError("hold_expired"); });
    render(<ClaimHoldCard client={client({ claimHold })} hold={HOLD} claim={{ region: "eu-de" }} onClaimed={vi.fn()} onJoinAgain={onJoinAgain} now={() => NOW} />);
    fireEvent.click(screen.getByRole("button", { name: "Claim my computer" }));
    fireEvent.click(await screen.findByRole("button", { name: "Join again" }));
    expect(onJoinAgain).toHaveBeenCalledTimes(1);
  });

  it("shows the expired state once the clock passes expiresAt, without a Claim button", () => {
    render(<ClaimHoldCard client={client()} hold={HOLD} claim={{ region: "eu-de" }} onClaimed={vi.fn()} now={() => NOW + 48 * 3_600_000} />);
    expect(screen.getByText("This invite has expired")).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Claim my computer" })).not.toBeInTheDocument();
  });
});

describe("ClaimHoldCard connectivity", () => {
  it("disables Claim as soon as the device goes offline and enables it again when back online", () => {
    render(<ClaimHoldCard client={client()} hold={HOLD} claim={{ region: "eu-de" }} onClaimed={vi.fn()} now={() => NOW} />);
    expect(screen.getByRole("button", { name: "Claim my computer" })).toBeEnabled();
    const setOnline = (value: boolean) => {
      Object.defineProperty(window.navigator, "onLine", { configurable: true, get: () => value });
      act(() => { window.dispatchEvent(new Event(value ? "online" : "offline")); });
    };
    setOnline(false);
    expect(screen.getByRole("button", { name: "Reconnect to claim" })).toBeDisabled();
    setOnline(true);
    expect(screen.getByRole("button", { name: "Claim my computer" })).toBeEnabled();
  });
});

describe("ClaimHoldCard server clock", () => {
  it("counts down from the server's clock, so a device clock that runs ahead does not end the hold early", () => {
    const expiresAt = new Date(NOW + 10 * 60_000).toISOString();
    // The device clock reads an hour later than the server.
    render(<ClaimHoldCard client={client()} hold={{ ...HOLD, expiresAt, serverNow: new Date(NOW).toISOString() }} claim={{ region: "eu-de" }} onClaimed={vi.fn()} now={() => NOW + 3_600_000} />);
    expect(screen.getByRole("button", { name: "Claim my computer" })).toBeInTheDocument();
    expect(screen.queryByText("This invite has expired")).not.toBeInTheDocument();
  });

  it("uses the device clock when the response has no server time", () => {
    const expiresAt = new Date(NOW + 10 * 60_000).toISOString();
    render(<ClaimHoldCard client={client()} hold={{ ...HOLD, expiresAt }} claim={{ region: "eu-de" }} onClaimed={vi.fn()} now={() => NOW + 3_600_000} />);
    expect(screen.getByText("This invite has expired")).toBeInTheDocument();
  });
});

describe("ClaimHoldCard edge cases", () => {
  it("shows Continue setup for a claimed hold even after its deadline", () => {
    render(<ClaimHoldCard client={client()} hold={{ ...HOLD, state: "claimed" }} claim={{ region: "eu-de" }} onClaimed={vi.fn()} now={() => NOW + 72 * 3_600_000} />);
    expect(screen.getByRole("button", { name: "Continue setup" })).toBeInTheDocument();
    expect(screen.queryByText("This invite has expired")).not.toBeInTheDocument();
  });

  it.each(["hold_expired", "not_found"] as const)("revalidates Continue setup and offers rejoin on %s", async (code) => {
    const onJoinAgain = vi.fn();
    const onClaimed = vi.fn();
    const claimHold = vi.fn(async () => { throw new GrowthClientError(code); });
    render(<ClaimHoldCard client={client({ claimHold })} hold={{ ...HOLD, state: "claimed" }} claim={{ region: "eu-de" }}
      onClaimed={onClaimed} onJoinAgain={onJoinAgain} now={() => NOW} />);

    fireEvent.click(screen.getByRole("button", { name: "Continue setup" }));

    expect(claimHold).toHaveBeenCalledWith({ region: "eu-de" });
    fireEvent.click(await screen.findByRole("button", { name: "Join again" }));
    expect(onClaimed).not.toHaveBeenCalled();
    expect(onJoinAgain).toHaveBeenCalledOnce();
  });

  it("shows a failed Join again and disables it while joining", () => {
    const { rerender } = render(<ClaimHoldCard client={client()} hold={{ ...HOLD, state: "expired" }} claim={{ region: "eu-de" }} onClaimed={vi.fn()} onJoinAgain={vi.fn()} joiningAgain now={() => NOW} />);
    expect(screen.getByRole("button", { name: "Joining…" })).toBeDisabled();
    rerender(<ClaimHoldCard client={client()} hold={{ ...HOLD, state: "expired" }} claim={{ region: "eu-de" }} onClaimed={vi.fn()} onJoinAgain={vi.fn()} joinAgainError="Waitlist full, check back soon." now={() => NOW} />);
    expect(screen.getByRole("alert")).toHaveTextContent("Waitlist full, check back soon.");
    expect(screen.getByRole("button", { name: "Join again" })).toBeEnabled();
  });

  it("hands over after a claim under StrictMode", async () => {
    const onClaimed = vi.fn();
    render(<React.StrictMode><ClaimHoldCard client={client()} hold={HOLD} claim={{ region: "eu-de" }} onClaimed={onClaimed} now={() => NOW} /></React.StrictMode>);
    await act(async () => { fireEvent.click(screen.getByRole("button", { name: "Claim my computer" })); });
    expect(onClaimed).toHaveBeenCalledTimes(1);
  });
});

describe("WaitlistCard with a hold", () => {
  it("shows the invited owner the claim card in-app", async () => {
    const entry: WaitlistEntry = {
      id: "8d3c2a52-5b7e-4f7e-9d2b-7c1f3a1d2e4f", region: HOLD.region, useCase: "coding", status: "invited",
      eta: { kind: "email" }, joinedAt: "2026-12-01T09:00:00.000Z", hold: { ...HOLD, expiresAt: new Date(Date.now() + 3_600_000).toISOString() },
    };
    const c = client({
      getFreeCapacity: vi.fn(async () => ({
        region: HOLD.region, state: "full" as const, wouldBePosition: 3, eta: { kind: "email" as const },
        waitlistFull: false, accountEmail: "ava@example.com", computedAt: "2026-12-08T09:00:00.000Z",
      })),
      getMyWaitlist: vi.fn(async () => ({ entries: [entry] })),
    });
    render(<WaitlistCard client={c} onClaimed={vi.fn()} />);
    expect(await screen.findByRole("button", { name: "Claim my computer" })).toBeInTheDocument();
  });

  it("never shows a join that failed for the previous region on the next region's card", async () => {
    const expired: WaitlistEntry = {
      id: "8d3c2a52-5b7e-4f7e-9d2b-7c1f3a1d2e4f", region: HOLD.region, useCase: "coding", status: "invited",
      eta: { kind: "email" }, joinedAt: "2026-12-01T09:00:00.000Z", hold: { ...HOLD, state: "expired", expiresAt: new Date(Date.now() - 60_000).toISOString() },
    };
    let failJoin!: (error: unknown) => void;
    const capacity = (id: string) => ({
      region: { id, label: id }, state: "full" as const, wouldBePosition: 3, eta: { kind: "email" as const },
      waitlistFull: false, accountEmail: "ava@example.com", computedAt: "2026-12-08T09:00:00.000Z",
    });
    const c = client({
      getFreeCapacity: vi.fn(async (input?: { region?: string }) => capacity(input?.region ?? "eu-de")),
      getMyWaitlist: vi.fn(async () => ({ entries: [expired] })),
      joinWaitlist: vi.fn(() => new Promise<WaitlistEntry>((_resolve, reject) => { failJoin = reject; })),
    });
    const { rerender } = render(<WaitlistCard client={c} region="eu-de" onClaimed={vi.fn()} />);
    fireEvent.click(await screen.findByRole("button", { name: "Join again" }));
    rerender(<WaitlistCard client={c} region="us-east" onClaimed={vi.fn()} />);
    await screen.findByText("You would be #3");
    const { GrowthClientError } = await import("../../../packages/ui/src/growth/growth-client.js");
    await act(async () => { failJoin(new GrowthClientError("waitlist_full")); });
    expect(screen.queryByRole("alert")).not.toBeInTheDocument();
    expect(screen.queryByText("Joining…")).not.toBeInTheDocument();
  });
});
