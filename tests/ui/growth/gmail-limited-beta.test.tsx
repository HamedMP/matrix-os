// @vitest-environment jsdom
import React from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import "@testing-library/jest-dom/vitest";
import { deriveGmailAccess } from "../../../packages/contracts/src/growth/index.js";
import { GmailLimitedBeta } from "../../../packages/ui/src/growth/GmailLimitedBeta.js";

/**
 * Spec 2793 R-GM-2 / R-GM-4 (81.14): non-pilot owners see "Gmail is in limited
 * beta" while gmail-public-access is off or the grant cap is reached, never an
 * OAuth error; the verified line shows only when platform config says so.
 */
afterEach(() => cleanup());

describe("deriveGmailAccess", () => {
  it("lets pilot owners connect whatever the switch", () => {
    expect(deriveGmailAccess({ pilot: true, publicAccess: false, grantAvailable: false, verified: false })).toEqual({ state: "connect", verifiedLine: false });
  });

  it("shows limited beta to everyone else while the switch is off or the cap is reached", () => {
    expect(deriveGmailAccess({ pilot: false, publicAccess: false, grantAvailable: true, verified: false }).state).toBe("limited_beta");
    expect(deriveGmailAccess({ pilot: false, publicAccess: true, grantAvailable: false, verified: false }).state).toBe("limited_beta");
    expect(deriveGmailAccess({ pilot: false, publicAccess: true, grantAvailable: true, verified: false }).state).toBe("connect");
  });

  it("shows the verified line only when verification is approved", () => {
    expect(deriveGmailAccess({ pilot: false, publicAccess: true, grantAvailable: true, verified: true }).verifiedLine).toBe(true);
    expect(deriveGmailAccess({ pilot: true, publicAccess: true, grantAvailable: true, verified: false }).verifiedLine).toBe(false);
  });
});

describe("GmailLimitedBeta", () => {
  it("explains the beta without any OAuth or error wording, and offers to notify", () => {
    const onNotify = vi.fn();
    render(<GmailLimitedBeta onNotify={onNotify}/>);
    expect(screen.getByRole("heading", { name: "Gmail is in limited beta" })).toBeInTheDocument();
    expect(document.body.textContent).not.toMatch(/oauth|error|failed|denied/i);
    fireEvent.click(screen.getByRole("button", { name: "Tell me when it's ready" }));
    expect(onNotify).toHaveBeenCalledTimes(1);
    expect(screen.getByText("We'll let you know.")).toBeInTheDocument();
  });

  it("has no notify button when the host offers none", () => {
    render(<GmailLimitedBeta/>);
    expect(screen.queryByRole("button")).not.toBeInTheDocument();
  });
});
