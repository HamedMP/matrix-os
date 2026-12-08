// @vitest-environment jsdom
import React from "react";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { JoinCard } from "../../../packages/ui/src/team/JoinCard.js";
import { deriveJoinView } from "../../../packages/ui/src/team/join-model.js";
import { redactJoinCode, redactJoinCodesBeforeSend } from "../../../shell/src/components/organization/redact-join-code.js";

afterEach(cleanup);

const valid = { state: "valid" as const, kind: "link" as const, organizationName: "Northwind", inviterName: "Maya Chen", role: "org:member" as const, requiresApproval: false };

function card(view: ReturnType<typeof deriveJoinView>, overrides: Partial<React.ComponentProps<typeof JoinCard>> = {}) {
  const handlers = { onSignUp: vi.fn(), onSignIn: vi.fn(), onAccept: vi.fn(), onDecline: vi.fn(), onRetry: vi.fn(), onRequestNew: vi.fn(async () => undefined) };
  render(<JoinCard view={view} {...handlers} {...overrides} />);
  return handlers;
}

describe("Join card (spec 2789 A3, frames L8.3–L8.5)", () => {
  it("derives one state per situation", () => {
    expect(deriveJoinView({ landing: "loading", signedIn: true })).toEqual({ kind: "loading" });
    expect(deriveJoinView({ landing: valid, signedIn: null })).toEqual({ kind: "loading" });
    expect(deriveJoinView({ landing: { state: "expired", organizationName: "Northwind" }, signedIn: true }).kind).toBe("dead");
    expect(deriveJoinView({ landing: valid, signedIn: false }).kind).toBe("signed_out");
    expect(deriveJoinView({ landing: valid, signedIn: true, account: { name: "Ava" } }).kind).toBe("confirm");
    expect(deriveJoinView({ landing: valid, signedIn: true, account: { name: "Ava" }, result: { status: "awaiting_approval", organizationName: "Northwind" } }).kind).toBe("result");
  });

  it("new user (L8.3): sign up stays on Matrix and says computers stay private, no provisioning step", () => {
    const handlers = card(deriveJoinView({ landing: { ...valid, kind: "email", maskedEmail: "l•••@example.com" }, signedIn: false }));
    expect(screen.getByText(/Maya Chen invited you as a Member\. Sign up with l•••@example\.com\./)).toBeTruthy();
    expect(screen.getByText("You can connect your own computers later. They stay private to you.")).toBeTruthy();
    fireEvent.click(screen.getByText("Create account and join"));
    expect(handlers.onSignUp).toHaveBeenCalledOnce();
  });

  it("existing user (L8.4): one decision, the account it applies to, and what changes", () => {
    const handlers = card(deriveJoinView({ landing: valid, signedIn: true, account: { name: "Ava Example", email: "ava@example.com" } }));
    expect(screen.getByText("Join Northwind?")).toBeTruthy();
    expect(screen.getByText("ava@example.com · signed in")).toBeTruthy();
    expect(screen.getByText("Your personal computers, chats and brain stay private")).toBeTruthy();
    fireEvent.click(screen.getByText("Join Northwind"));
    expect(handlers.onAccept).toHaveBeenCalledOnce();
  });

  it("dead invite (L8.5): explains instead of erroring and sends a new-invite request", async () => {
    const handlers = card(deriveJoinView({ landing: { state: "expired", organizationName: "Northwind" }, signedIn: true }));
    expect(screen.getByText("This invite has expired")).toBeTruthy();
    fireEvent.change(screen.getByLabelText("Your email"), { target: { value: "leo@example.com" } });
    fireEvent.click(screen.getByText("Request a new invite"));
    await waitFor(() => expect(handlers.onRequestNew).toHaveBeenCalledWith("leo@example.com"));
    expect(await screen.findByText(/its admins have been told/)).toBeTruthy();
  });

  it("shows a pending Clerk join with Try again, never as joined", () => {
    const handlers = card(deriveJoinView({ landing: valid, signedIn: true, account: { name: "Ava" }, result: { status: "pending", organizationName: "Northwind" } }));
    expect(screen.queryByText(/Welcome to/)).toBeNull();
    fireEvent.click(screen.getByText("Try again"));
    expect(handlers.onRetry).toHaveBeenCalledOnce();
  });
});

describe("join code redaction for analytics", () => {
  it("replaces the code in every URL property PostHog sends", () => {
    const code = "AbCdEfGhIjKlMnOpQrStUv";
    expect(redactJoinCode(`https://app.matrix-os.com/join/${code}?x=1`)).toBe("https://app.matrix-os.com/join/:code?x=1");
    const event = redactJoinCodesBeforeSend({ properties: { $current_url: `https://a/join/${code}`, $pathname: `/join/${code}`, other: code }, $set_once: { $initial_pathname: `/join/${code}` } });
    expect(JSON.stringify({ ...event, properties: { ...event.properties, other: "" } })).not.toContain(code);
  });
});

describe("FDE join card (spec 2789 D1, frame 23.2)", () => {
  it("lists what an FDE can and cannot do and joins as FDE", () => {
    const onAccept = vi.fn();
    render(<JoinCard view={deriveJoinView({ landing: { ...valid, kind: "fde", organizationName: "Acme Studio" }, signedIn: true, account: { name: "Hamed" } })}
      onSignUp={vi.fn()} onSignIn={vi.fn()} onAccept={onAccept} onDecline={vi.fn()} onRetry={vi.fn()} onRequestNew={vi.fn(async () => undefined)} />);
    expect(screen.getByText("Acme Studio invited you as a forward-deployed engineer")).toBeTruthy();
    expect(screen.getByText("Read members' private chats or files")).toBeTruthy();
    expect(screen.getByText(/You stay signed in to your main account/)).toBeTruthy();
    fireEvent.click(screen.getByText("Join as FDE"));
    expect(onAccept).toHaveBeenCalledOnce();
  });
});
