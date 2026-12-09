// @vitest-environment jsdom
import React from "react";
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import "@testing-library/jest-dom/vitest";
import type { CreditState } from "../../../packages/contracts/src/growth/index.js";
import { CreditNotices } from "../../../packages/ui/src/growth/CreditNotices.js";
import { deriveCreditBanner, describeReset, isDailyLimitReached, lowCreditThreshold } from "../../../packages/ui/src/growth/credit.js";

/**
 * 81.8 credit derivations and notices with the real derivation (spec 2793
 * R-CR-5, R-CR-6). Faults detected: a threshold below $1 or 15 %, a banner
 * that flashes on one low read, a dismissed banner returning before a further
 * 50 % drop, a cap reported for add-on owners, an action that silently does
 * nothing when its host is missing, and "never expires" shown without the
 * ledger's word.
 */
const NOW = Date.parse("2026-12-08T18:48:00.000Z");
const BASE: CreditState = {
  promotionalRemainingMicrousd: 600_000, promotionalGrantedMicrousd: 5_000_000, addonRemainingMicrousd: 0,
  addonNeverExpires: false, dailyCapMicrousd: 1_000_000, spentTodayMicrousd: 400_000,
  resetAt: "2026-12-09T00:00:00.000Z", computedAt: "2026-12-08T18:48:00.000Z",
};

beforeAll(() => {
  HTMLDialogElement.prototype.showModal = function () { this.open = true; };
  HTMLDialogElement.prototype.close = function () { this.open = false; };
});
afterEach(() => cleanup());

describe("credit derivations", () => {
  it("uses the larger of $1.00 and 15 % of the grant", () => {
    expect(lowCreditThreshold(BASE)).toBe(1_000_000);
    expect(lowCreditThreshold({ ...BASE, promotionalGrantedMicrousd: 10_000_000 })).toBe(1_500_000);
  });

  it("needs two low reads 5 s apart, and stays dismissed until a further 50 % drop", () => {
    const first = deriveCreditBanner(BASE, {}, NOW);
    expect(first.show).toBe(false);
    expect(deriveCreditBanner(BASE, first.memory, NOW + 4_999).show).toBe(false);
    const second = deriveCreditBanner(BASE, first.memory, NOW + 5_000);
    expect(second).toMatchObject({ show: true, label: "Starter credit low · $0.60 left" });
    const dismissed = { ...second.memory, dismissedAtMicrousd: 600_000 };
    expect(deriveCreditBanner({ ...BASE, promotionalRemainingMicrousd: 400_000 }, dismissed, NOW + 10_000).show).toBe(false);
    expect(deriveCreditBanner({ ...BASE, promotionalRemainingMicrousd: 300_000 }, dismissed, NOW + 10_000).show).toBe(true);
  });

  it("never shows the banner for an owner with add-on credit or no grant", () => {
    expect(deriveCreditBanner({ ...BASE, addonRemainingMicrousd: 1 }, { firstLowAt: 0 }, NOW).show).toBe(false);
    expect(deriveCreditBanner({ ...BASE, promotionalGrantedMicrousd: 0 }, { firstLowAt: 0 }, NOW).show).toBe(false);
  });

  it("detects the daily limit only with a cap", () => {
    expect(isDailyLimitReached({ ...BASE, spentTodayMicrousd: 1_000_000 })).toBe(true);
    expect(isDailyLimitReached({ ...BASE, dailyCapMicrousd: null, spentTodayMicrousd: 9_000_000 })).toBe(false);
    expect(describeReset(BASE.resetAt, NOW, "en-GB")).toMatch(/· in 5 h 12 min$/);
  });
});

describe("CreditNotices (81.8)", () => {
  it("offers the four actions and disables those without a host, with copy", async () => {
    const onUseOwnKey = vi.fn();
    const onAction = vi.fn();
    const client = { getCreditState: vi.fn(async () => ({ ...BASE, spentTodayMicrousd: 1_000_000 })) };
    render(<CreditNotices client={client} onUseOwnKey={onUseOwnKey} onAction={onAction} now={() => NOW} pollMs={60_000} />);
    expect(await screen.findByText("Today's AI limit reached")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Add credit" })).toBeDisabled();
    expect(screen.getAllByText("Checkout is unavailable right now")).toHaveLength(2);
    expect(screen.queryByText(/never expires/)).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Connect" }));
    expect(onUseOwnKey).toHaveBeenCalledTimes(1);
    expect(onAction).toHaveBeenCalledWith("own_key");
    expect(screen.queryByText("Today's AI limit reached")).not.toBeInTheDocument();
  });

  it("says credit never expires only when the ledger says so", async () => {
    const client = { getCreditState: vi.fn(async () => ({ ...BASE, spentTodayMicrousd: 1_000_000, addonNeverExpires: true })) };
    render(<CreditNotices client={client} onAddCredit={vi.fn()} now={() => NOW} pollMs={60_000} />);
    expect(await screen.findByText("Lifts today's cap; credit never expires")).toBeInTheDocument();
  });

  it("shows the low banner after a second low read", async () => {
    vi.useFakeTimers();
    try {
      let clock = NOW;
      const client = { getCreditState: vi.fn(async () => ({ ...BASE })) };
      render(<CreditNotices client={client} now={() => clock} pollMs={5_000} />);
      await act(async () => { await Promise.resolve(); });
      expect(screen.queryByTestId("growth-credit-low-banner")).not.toBeInTheDocument();
      clock += 5_000;
      await act(async () => { vi.advanceTimersByTime(5_000); await Promise.resolve(); });
      expect(screen.getByTestId("growth-credit-low-banner")).toHaveTextContent("Starter credit low · $0.60 left");
    } finally {
      vi.useRealTimers();
    }
  });
});
