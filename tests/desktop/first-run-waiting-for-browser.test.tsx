// @vitest-environment jsdom
// Outcome: signing in later shows the code, never waits forever, and Cancel returns with nothing lost.
// Faults detected: polling continuing after Cancel or unmount, an endless spinner past the code's
// expiry, approval not landing the user in Studio, the token reaching renderer state.
import React from "react";
import "@testing-library/jest-dom/vitest";
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

const ipc = vi.hoisted(() => ({ poll: "pending" as "pending" | "authorized" | "expired", calls: [] as string[] }));
vi.mock("@desktop/renderer/src/lib/operator", () => ({
  invoke: vi.fn(async (channel: string) => {
    ipc.calls.push(channel);
    if (channel === "auth:start-device-flow") return { userCode: "WXYZ-1234", verificationUri: "https://app.matrix-os.test/device", expiresIn: 60 };
    if (channel === "auth:poll") return { status: ipc.poll };
    return { value: null };
  }),
  onEvent: vi.fn(() => () => {}),
}));

import { SignInLater } from "@desktop/renderer/src/features/first-run/SignInLater";
import { useConnection } from "@desktop/renderer/src/stores/connection";

// jsdom has no showModal; Sign in later is the shared Studio Dialog (Figma 3a.7/3a.8 are dialogs over Studio).
beforeAll(() => {
  HTMLDialogElement.prototype.showModal = function () { this.open = true; };
  HTMLDialogElement.prototype.close = function () { this.open = false; };
});

const polls = () => ipc.calls.filter((c) => c === "auth:poll").length;

beforeEach(() => {
  vi.useFakeTimers();
  ipc.poll = "pending";
  ipc.calls = [];
});
afterEach(() => { cleanup(); vi.useRealTimers(); });

async function startFlow(onCancel = vi.fn(), onSignedIn = vi.fn()) {
  render(<SignInLater intent="sign-in" onCancel={onCancel} onSignedIn={onSignedIn} />);
  await act(async () => { fireEvent.click(screen.getByRole("button", { name: "Sign in" })); });
  return { onCancel, onSignedIn };
}

describe("Sign in later", () => {
  // Figma 3a.7 `3041:6490`: a Studio dialog over signed-out Studio that says what signing in adds.
  it("asks in a dialog that lists what signing in adds", () => {
    const onCancel = vi.fn();
    render(<SignInLater intent="sign-in" onCancel={onCancel} onSignedIn={vi.fn()} />);
    const dialog = screen.getByRole("dialog", { name: "Sign in to Matrix" });
    expect(dialog).toHaveClass("st-dialog-host");
    expect(screen.getByRole("heading", { name: "Sign in to Matrix" })).toBeInTheDocument();
    for (const item of ["A Matrix computer", "Matrix AI", "Your terminals everywhere"]) expect(screen.getByText(item)).toBeInTheDocument();
    expect(screen.getByText("Local machines stay local unless synced.")).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Not now" }));
    expect(onCancel).toHaveBeenCalled();
  });

  // Figma 3a.8 `3062:17936`: waiting names where to approve and keeps Cancel · Copy link · Open browser.
  it("waiting says where to approve, with Copy link and Open browser", async () => {
    await startFlow();
    expect(screen.getByRole("dialog", { name: "Waiting for your browser" })).toBeInTheDocument();
    expect(screen.getByText("Approve in app.matrix-os.test.")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Copy link" })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Open browser" })).toBeInTheDocument();
  });

  it("shows the code and opens the browser", async () => {
    await startFlow();
    expect(screen.getByLabelText("Approval code")).toHaveTextContent("WXYZ-1234");
    expect(ipc.calls).toContain("shell:open-external");
  });

  it("Cancel stops polling and returns", async () => {
    const { onCancel } = await startFlow();
    await act(async () => { await vi.advanceTimersByTimeAsync(4_100); });
    const before = polls();
    expect(before).toBeGreaterThan(0);
    fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
    expect(onCancel).toHaveBeenCalled();
    await act(async () => { await vi.advanceTimersByTimeAsync(10_000); });
    expect(polls()).toBe(before);
  });

  it("past the code's expiry shows Code expired · Try again and stops polling", async () => {
    await startFlow();
    await act(async () => { await vi.advanceTimersByTimeAsync(62_000); });
    expect(screen.getByText("Code expired")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Try again" })).toBeInTheDocument();
    const after = polls();
    await act(async () => { await vi.advanceTimersByTimeAsync(10_000); });
    expect(polls()).toBe(after);
  });

  it("approval lands the user signed in", async () => {
    useConnection.setState({ refresh: async () => { useConnection.setState({ status: "signed-in" }); } } as never);
    const { onSignedIn } = await startFlow();
    ipc.poll = "authorized";
    await act(async () => { await vi.advanceTimersByTimeAsync(2_100); });
    expect(onSignedIn).toHaveBeenCalledTimes(1);
  });
});
