// @vitest-environment jsdom
import React from "react";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { AccountPage } from "../../../packages/ui/src/settings/account/AccountPage.js";

afterEach(cleanup);
// jsdom has no showModal; the shared Studio Dialog drives a native <dialog>.
beforeAll(() => {
  HTMLDialogElement.prototype.showModal = function () { this.open = true; };
  HTMLDialogElement.prototype.close = function () { this.open = false; };
});

// Spec 2792 LC-21, Figma 3g.15 (3050:14426) and L13.1 (3187:145629). User
// outcomes: sign-out lists what is still on its way with Wait / Sign out
// anyway, says nothing is synced only for what it checked, and never leaves
// the page before sign-out succeeds. Faults caught: a false "all synced", an
// optimistic sign-out, a swallowed failure.
const identity = { name: "Ava Example", email: "ava@example.com", signInMethod: "Google" };
const ready = (items: Array<{ kind: string; label: string }>) => async () => ({ items, checked: ["home_mirror"], observedAt: new Date().toISOString() });

function open(props: Partial<React.ComponentProps<typeof AccountPage>> = {}) {
  render(<AccountPage identity={identity} deviceLabel="This Mac" loadReadiness={ready([])} onSignOut={async () => undefined} {...props} />);
  fireEvent.click(screen.getByRole("button", { name: "Sign out" }));
  return screen.getByRole("dialog", { name: "Sign out of Matrix?" });
}

describe("AccountPage", () => {
  it("shows identity and the sign-in method", () => {
    render(<AccountPage identity={identity} deviceLabel="This Mac" loadReadiness={ready([])} onSignOut={async () => undefined} />);
    expect(screen.getByText("Ava Example")).toBeTruthy();
    expect(screen.getByText("ava@example.com · signed in with Google")).toBeTruthy();
  });

  it("lists pending work with Wait and Sign out anyway", async () => {
    open({ loadReadiness: ready([{ kind: "files", label: "Your files are still syncing" }]) });
    expect(await screen.findByText("Your files are still syncing")).toBeTruthy();
    expect(screen.getByRole("button", { name: "Wait" })).toBeTruthy();
    expect(screen.getByRole("button", { name: "Sign out anyway" })).toBeTruthy();
  });

  it("shows no sync list and no 'all synced' when nothing is pending, and says when it could not check", async () => {
    const dialog = open();
    await vi.waitFor(() => expect(dialog.textContent).not.toContain("Checking for work"));
    expect(dialog.textContent).not.toMatch(/synced|Nothing waiting/i);
    expect(dialog.querySelector(".mx-dialog__pending")).toBeNull();
    cleanup();
    vi.spyOn(console, "warn").mockImplementation(() => undefined);
    open({ loadReadiness: async () => { throw new TypeError("offline"); } });
    expect(await screen.findByText("Matrix couldn’t check for unsynced work.")).toBeTruthy();
    vi.restoreAllMocks();
  });

  it("keeps the dialog with an error when sign-out fails, and shows progress meanwhile", async () => {
    vi.spyOn(console, "warn").mockImplementation(() => undefined);
    let reject!: (error: Error) => void;
    const dialog = open({ onSignOut: () => new Promise<void>((_, fail) => { reject = fail; }) });
    const confirm = await vi.waitFor(() => {
      const button = [...dialog.querySelectorAll("button")].find((node) => node.textContent === "Sign out");
      if (!button || button.disabled) throw new Error("not ready");
      return button;
    });
    fireEvent.click(confirm);
    expect(screen.getByRole("button", { name: "Signing out…" })).toBeTruthy();
    reject(new Error("network"));
    expect(await screen.findByRole("alert")).toBeTruthy();
    expect(screen.getByRole("dialog")).toBeTruthy();
    vi.restoreAllMocks();
  });
});
