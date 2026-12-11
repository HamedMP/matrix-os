// @vitest-environment jsdom
// Outcome: a new Electron user with no account reaches Studio on This Mac in one click; the account is
// asked for only for a Matrix computer; flags off keeps today's sign-in. Faults detected: Welcome shown
// with the kill switch off, a returning user seeing Welcome again, "Get a Matrix computer" skipping
// sign-in, no way back from sign-in.
import React from "react";
import "@testing-library/jest-dom/vitest";
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

const stored = vi.hoisted(() => ({ firstRun: null as unknown }));
vi.mock("@desktop/renderer/src/lib/operator", () => ({
  invoke: vi.fn(async (channel: string, payload: { key: string; value?: unknown }) => {
    if (channel === "state:get") return { value: payload.key === "firstRun" ? stored.firstRun : null };
    if (channel === "state:set" && payload.key === "firstRun") stored.firstRun = payload.value;
    return {};
  }),
  onEvent: vi.fn(() => () => {}),
}));
vi.mock("@desktop/renderer/src/features/signin/SignIn", () => ({ default: () => <div>today's sign in</div> }));
vi.mock("@desktop/renderer/src/features/first-run/SignedOutStudio", async (load) => ({
  ...(await load<object>()),
  SignedOutStudio: ({ onSignIn }: { onSignIn: () => void }) => <button type="button" onClick={onSignIn}>signed-out studio</button>,
}));
vi.mock("@desktop/renderer/src/features/first-run/AddSshServer", () => ({ AddSshServer: ({ onAdded }: { onAdded: () => void }) => <button type="button" onClick={onAdded}>ssh dialog</button> }));
vi.mock("@desktop/renderer/src/features/support/desktop-feature-flags", () => ({ createDesktopFeatureFlagSource: () => undefined }));

async function loadGate(flags: string) {
  vi.resetModules();
  vi.stubEnv("VITE_MATRIX_FLAGS", flags);
  const { default: FirstRunGate } = await import("@desktop/renderer/src/features/first-run/FirstRunGate");
  render(<FirstRunGate />);
  await act(async () => { await Promise.resolve(); await Promise.resolve(); });
}

beforeAll(() => {
  HTMLDialogElement.prototype.showModal = function () { this.open = true; };
  HTMLDialogElement.prototype.close = function () { this.open = false; };
});
beforeEach(() => { stored.firstRun = null; });
afterEach(() => { cleanup(); vi.unstubAllEnvs(); });

describe("FirstRunGate", () => {
  it("flags off → today's SignIn", async () => {
    await loadGate("");
    expect(screen.getByText("today's sign in")).toBeInTheDocument();
    expect(document.documentElement.hasAttribute("data-studio-v2")).toBe(false);
  });

  // P1 (Hamed, bugs/electron-welcome-unstyled.md): Studio tokens are scoped to [data-studio-v2], which only
  // the Studio root set, so Welcome / SSH / Sign in later rendered with every var(--studio-*) undefined.
  it("Welcome and Sign in later get the Studio tokens (data-studio-v2 on the document root)", async () => {
    await loadGate("all");
    expect(screen.getByRole("heading", { name: "Welcome to Matrix" })).toBeInTheDocument();
    expect(document.documentElement.hasAttribute("data-studio-v2")).toBe(true);
    fireEvent.click(screen.getByRole("button", { name: /Get a Matrix computer/ }));
    expect(document.documentElement.hasAttribute("data-studio-v2")).toBe(true);
    cleanup();
    expect(document.documentElement.hasAttribute("data-studio-v2")).toBe(false);
  });

  it("first_run kill switch off → SignIn even with the Studio flags on", async () => {
    await loadGate("studio_v2,studio_v2_shell,-studio_v2_first_run");
    expect(screen.getByText("today's sign in")).toBeInTheDocument();
  });

  it("new user: Welcome → Use this Mac → signed-out Studio, remembered next launch", async () => {
    await loadGate("all");
    expect(screen.getByRole("heading", { name: "Welcome to Matrix" })).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: /Use this (Mac|computer)/ }));
    expect(screen.getByText("signed-out studio")).toBeInTheDocument();
    expect(stored.firstRun).toMatchObject({ completed: true, choice: "this-mac" });
    cleanup();
    await loadGate("all");
    expect(screen.getByText("signed-out studio")).toBeInTheDocument();
  });

  it("Add an SSH server completes first run once a server is added", async () => {
    await loadGate("all");
    fireEvent.click(screen.getByRole("button", { name: /Add an SSH server/ }));
    fireEvent.click(screen.getByText("ssh dialog"));
    expect(stored.firstRun).toMatchObject({ completed: true, choice: "ssh" });
  });

  // P1 (bugs/visual-electron-signin-lands-in-desktop.md): approval flips the app to signed-in and unmounts this
  // gate before SignInLater's onSignedIn runs, so Studio was never chosen and sign-in landed in the legacy
  // Desktop. Studio is chosen when the user starts signing in from first run.
  it("starting sign-in from signed-out Studio already chooses Studio for after sign-in", async () => {
    await loadGate("all");
    fireEvent.click(screen.getByRole("button", { name: /Use this (Mac|computer)/ }));
    const { useStudioShell } = await import("@desktop/renderer/src/stores/studio/studio-shell");
    useStudioShell.setState({ active: false });
    fireEvent.click(screen.getByText("signed-out studio"));
    expect(useStudioShell.getState().active).toBe(true);
  });

  it("Get a Matrix computer asks for an account; Not now returns to Welcome", async () => {
    await loadGate("all");
    fireEvent.click(screen.getByRole("button", { name: /Get a Matrix computer/ }));
    expect(screen.getByRole("button", { name: "Create account" })).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Not now" }));
    expect(screen.getByRole("heading", { name: "Welcome to Matrix" })).toBeInTheDocument();
  });

  // Figma 3a.7 `3041:6490`: Sign in later is a dialog over signed-out Studio, so open terminals stay
  // mounted and attached while the user signs in; Not now just closes it.
  it("signing in from signed-out Studio keeps Studio mounted under the dialog", async () => {
    await loadGate("all");
    fireEvent.click(screen.getByRole("button", { name: /Use this (Mac|computer)/ }));
    fireEvent.click(screen.getByText("signed-out studio"));
    expect(screen.getByRole("dialog", { name: "Sign in to Matrix" })).toBeInTheDocument();
    expect(screen.getByText("signed-out studio")).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Not now" }));
    expect(screen.queryByRole("dialog", { name: "Sign in to Matrix" })).not.toBeInTheDocument();
    expect(screen.getByText("signed-out studio")).toBeInTheDocument();
  });
});
