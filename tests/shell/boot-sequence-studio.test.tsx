// @vitest-environment jsdom

import React from "react";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const clerkState = vi.hoisted(() => ({
  isLoaded: true,
  isSignedIn: true,
  getToken: vi.fn(async () => "clerk-token"),
}));
const onboardingNavigation = vi.hoisted(() => ({
  navigate: vi.fn(),
}));

vi.mock("@clerk/nextjs", () => ({
  useAuth: () => ({
    isLoaded: clerkState.isLoaded,
    isSignedIn: clerkState.isSignedIn,
    getToken: clerkState.getToken,
  }),
  RedirectToSignIn: () => <div data-testid="redirect-to-sign-in">redirecting to sign in</div>,
}));

vi.mock("@/lib/onboarding-navigation", () => ({
  navigateForOnboarding: onboardingNavigation.navigate,
}));

vi.mock("@/components/UserButton", () => ({
  UserButton: () => <button type="button">Account menu</button>,
}));

import { BootSequence } from "../../shell/src/components/BootSequence";
import type { JourneyState } from "../../shell/src/hooks/useJourney";

function mockJourney(state: JourneyState, journeyStatus = 200) {
  const fetchMock = vi.fn(async (input: RequestInfo | URL, _init?: RequestInit) => {
    const url = typeof input === "string" ? input : input.toString();
    if (url.includes("/api/journey")) {
      return new Response(JSON.stringify(state), { status: journeyStatus, headers: { "content-type": "application/json" } });
    }
    return new Response(JSON.stringify({ status: "started" }), { status: 200, headers: { "content-type": "application/json" } });
  });
  vi.stubGlobal("fetch", fetchMock);
  return fetchMock;
}

// Spec 2792 LC-8 (A4), Figma L4.3 / L4.4. User outcome: with the Studio v2
// flags on, a build shows honest steps, then the three doors once it is ready
// and healthy, then the shell. Faults caught: doors shown to an owner who did
// not just build, doors shown while the gateway is degraded, steps missing.
describe("BootSequence with Studio v2 lifecycle", () => {
  beforeEach(() => {
    clerkState.isLoaded = true;
    clerkState.isSignedIn = true;
    vi.stubEnv("NEXT_PUBLIC_MATRIX_FLAGS", "all");
  });
  afterEach(() => {
    cleanup();
    vi.unstubAllGlobals();
    vi.unstubAllEnvs();
    vi.restoreAllMocks();
  });

  const building: JourneyState = {
    phase: "provisioning", detail: "Building your Matrix computer…", nextAction: { kind: "wait" },
    progress: { stage: "booting", startedAt: new Date().toISOString() },
  };
  const ready: JourneyState = { phase: "ready", detail: "Ready", nextAction: { kind: "open_shell" } };

  it("shows the steps while building, then the doors once, then the shell", async () => {
    let current = building;
    vi.stubGlobal("fetch", vi.fn(async () => new Response(JSON.stringify(current), { status: 200, headers: { "content-type": "application/json" } })));
    render(<BootSequence><div data-testid="shell">SHELL</div></BootSequence>);
    expect(await screen.findByText("Installing Matrix")).toBeTruthy();
    current = ready;
    // The journey polls every 4 s while building.
    fireEvent.click(await screen.findByRole("button", { name: /Open Studio/ }, { timeout: 6_000 }));
    expect(await screen.findByTestId("shell")).toBeTruthy();
    expect(new URL(window.location.href).searchParams.get("open")).toBe("studio");
  }, 10_000);

  it("waits on a degraded gateway instead of showing the doors", async () => {
    let current = building;
    vi.stubGlobal("fetch", vi.fn(async () => new Response(JSON.stringify(current), { status: 200, headers: { "content-type": "application/json" } })));
    render(<BootSequence><div data-testid="shell">SHELL</div></BootSequence>);
    await screen.findByText("Installing Matrix");
    current = { ...ready, readiness: { status: "degraded", failing: ["gateway"] } };
    expect(await screen.findByTestId("shell", {}, { timeout: 6_000 })).toBeTruthy();
    expect(screen.queryByText("Your Matrix computer is ready")).toBeNull();
  }, 10_000);

  it("goes straight to the shell for an owner who did not build in this session", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => new Response(JSON.stringify(ready), { status: 200, headers: { "content-type": "application/json" } })));
    render(<BootSequence><div data-testid="shell">SHELL</div></BootSequence>);
    expect(await screen.findByTestId("shell")).toBeTruthy();
    expect(screen.queryByText("Your Matrix computer is ready")).toBeNull();
  });
});
