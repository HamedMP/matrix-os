// @vitest-environment jsdom
import React from "react";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { BillingPage } from "../../../packages/ui/src/settings/billing/BillingPage.js";

afterEach(cleanup);

// Spec 2792 LC-9, Figma 3g.16 (3050:15183). User outcome: a paid owner sees
// the plan with its renewal date, the card on file and invoices 12 at a time.
// Faults caught: a guessed renewal date or card, a blank page on failure,
// pagination that drops earlier invoices.
const plan = { label: "Builder", monthlyUsd: 100, memoryGb: 32, computerLabel: "Main computer" };
const invoice = (n: number) => ({ id: `in_${n}`, createdAt: "2026-12-07T10:00:00.000Z", amountMinor: 10_000, currency: "usd", status: "paid", description: "Builder", pdfUrl: `https://pay.stripe.com/${n}` });

describe("BillingPage", () => {
  it("shows plan, renewal, card and invoices, and pages through more", async () => {
    const load = vi.fn(async (cursor: string | null) => cursor
      ? { renewsAt: null, paymentMethod: null, invoices: [invoice(99)], nextCursor: null }
      : { renewsAt: "2027-01-07T00:00:00.000Z", paymentMethod: { brand: "visa", last4: "4242", expMonth: 8, expYear: 2028 }, invoices: Array.from({ length: 12 }, (_, n) => invoice(n)), nextCursor: "in_11" });
    const onManageBilling = vi.fn();
    render(<BillingPage plan={plan} loadDetails={load} onManageBilling={onManageBilling} />);
    expect(await screen.findByText("Visa •••• 4242")).toBeTruthy();
    expect(screen.getByText(/\$100 \/ month · Main computer · 32 GB · renews/)).toBeTruthy();
    expect(screen.getAllByRole("link", { name: /Download invoice/ })).toHaveLength(12);
    fireEvent.click(screen.getByRole("button", { name: "Show more invoices" }));
    await vi.waitFor(() => expect(screen.getAllByRole("link", { name: /Download invoice/ })).toHaveLength(13));
    expect(screen.getByText("Visa •••• 4242")).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Show more invoices" })).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Update" }));
    expect(onManageBilling).toHaveBeenCalledTimes(1);
  });

  it("leaves out a renewal date and card it does not know, and says when details failed", async () => {
    vi.spyOn(console, "warn").mockImplementation(() => undefined);
    render(<BillingPage plan={plan} loadDetails={async () => { throw new TypeError("offline"); }} />);
    expect((await screen.findByRole("alert")).textContent).toContain("unavailable");
    expect(screen.getByText("$100 / month · Main computer · 32 GB")).toBeTruthy();
    expect(screen.queryByText(/••••/)).toBeNull();
    vi.restoreAllMocks();
  });

  it("says there are no invoices yet instead of an empty list", async () => {
    render(<BillingPage plan={plan} loadDetails={async () => ({ renewsAt: null, paymentMethod: null, invoices: [], nextCursor: null })} />);
    expect(await screen.findByText("No invoices yet.")).toBeTruthy();
  });
});
