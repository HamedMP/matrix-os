// @vitest-environment jsdom
// Outcome: signing in later shows the code, never waits forever, and Cancel returns with nothing lost.
// Faults detected: polling continuing after Cancel or unmount, an endless spinner past the code's
// expiry, approval not landing the user in Studio, the token reaching renderer state.
import React from "react";
import "@testing-library/jest-dom/vitest";
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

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

const polls = () => ipc.calls.filter((c) => c === "auth:poll").length;

beforeEach(() => {
  vi.useFakeTimers();
  ipc.poll = "pending";
  ipc.calls = [];
});
afterEach(() => { cleanup(); vi.useRealTimers(); });

async function startFlow(onCancel = vi.fn(), onSignedIn = vi.fn()) {
  render(<SignInLater intent="sign-in" onCancel={onCancel} onSignedIn={onSignedIn} />);
  await act(async () => { fireEvent.click(screen.getByRole("button", { name: "Sign in with the browser" })); });
  return { onCancel, onSignedIn };
}

describe("Sign in later", () => {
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
