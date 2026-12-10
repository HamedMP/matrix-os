// @vitest-environment jsdom
import React from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import "@testing-library/jest-dom/vitest";
import { ReferralRow } from "../../../packages/ui/src/growth/ReferralRow.js";
import { attachReferralFromFirstTouch } from "../../../packages/ui/src/growth/referral-attach.js";

/**
 * 81.13 ReferralRow (spec 2793 R-REF-3) and the first-touch attach (R-REF-1).
 * Faults detected: counts not shown exactly, a mailto that carries anything but
 * the link, an invalid or repeated attach.
 */
afterEach(() => { cleanup(); window.localStorage.clear(); });

const SUMMARY = {
  code: "k3x9q2-7Q2", link: "https://matrix-os.com/r/k3x9q2-7Q2", invited: 4, joined: 2, earnedMicrousd: 5_000_000,
  friendMicrousd: 5_000_000, referrerMicrousd: 5_000_000, monthlyCapMicrousd: 50_000_000,
};

describe("ReferralRow (81.13)", () => {
  it("shows the link and the exact counts", async () => {
    render(<ReferralRow client={{ getReferral: vi.fn(async () => SUMMARY) }} />);
    expect(await screen.findByDisplayValue("https://matrix-os.com/r/k3x9q2-7Q2")).toBeInTheDocument();
    expect(screen.getByRole("heading", { name: "Give $5, get $5" })).toBeVisible();
    expect(screen.getByText(/up to \$50 a month/i)).toBeVisible();
    const activity = within(screen.getByLabelText("Referral activity"));
    expect(activity.getByText("4")).toBeVisible();
    expect(activity.getByText("2")).toBeVisible();
    expect(activity.getByText("$5.00")).toBeVisible();
  });

  it("shows a generic error when the summary is unavailable", async () => {
    render(<ReferralRow client={{ getReferral: vi.fn(async () => { throw new Error("x"); }) }} />);
    expect(await screen.findByRole("alert")).toHaveTextContent("Referrals are unavailable right now.");
  });

  it("hands the draft to the host without navigating and selects the link if Copy is unavailable", async () => {
    const compose = vi.fn();
    render(<ReferralRow onComposeEmail={compose} client={{ getReferral: vi.fn(async () => SUMMARY) }} />);
    const link = await screen.findByDisplayValue<HTMLInputElement>(SUMMARY.link);
    const location = window.location.href;
    fireEvent.click(screen.getByRole("button", { name: "Email" }));
    expect(compose).toHaveBeenCalledExactlyOnceWith({
      subject: "$5 of AI credit on Matrix",
      body: `Get your own agent computer: ${SUMMARY.link}`,
    });
    expect(window.location.href).toBe(location);
    fireEvent.click(screen.getByRole("button", { name: "Copy" }));
    expect(await screen.findByRole("status")).toHaveTextContent("Copy the link from the field.");
    expect(link).toHaveFocus();
    expect(link.selectionStart).toBe(0);
    expect(link.selectionEnd).toBe(SUMMARY.link.length);
  });
});

describe("attachReferralFromFirstTouch", () => {
  it("attaches a valid first-touch ref once", async () => {
    window.localStorage.setItem("matrix_first_touch_v1", JSON.stringify({ ref: "k3x9q2-7Q2", utm_source: "x" }));
    const client = { attachReferral: vi.fn(async () => ({ state: "attached" })) };
    await attachReferralFromFirstTouch(client);
    await attachReferralFromFirstTouch(client);
    expect(client.attachReferral).toHaveBeenCalledTimes(1);
    expect(client.attachReferral).toHaveBeenCalledWith({ code: "k3x9q2-7Q2" });
  });

  it("ignores an invalid ref", async () => {
    window.localStorage.setItem("matrix_first_touch_v1", JSON.stringify({ ref: "<script>" }));
    const client = { attachReferral: vi.fn() };
    await attachReferralFromFirstTouch(client);
    expect(client.attachReferral).not.toHaveBeenCalled();
  });
});
