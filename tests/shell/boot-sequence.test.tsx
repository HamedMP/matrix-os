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

async function answerAcquisitionSource(): Promise<void> {
  fireEvent.click(await screen.findByRole("radio", { name: "TikTok" }));
  fireEvent.click(screen.getByRole("button", { name: "Continue" }));
  await screen.findByRole("button", { name: "Build VPS" });
}

const baseState: JourneyState = {
  phase: "plan_required",
  detail: "Choose a plan to create your Matrix computer.",
  nextAction: { kind: "open_plans", url: "https://app.matrix-os.com/?plans=1" },
};

describe("BootSequence", () => {
  beforeEach(() => {
    clerkState.isLoaded = true;
    clerkState.isSignedIn = true;
    onboardingNavigation.navigate.mockReset();
  });
  afterEach(() => {
    cleanup();
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  it("renders children immediately when a platform session is already verified", () => {
    mockJourney(baseState);
    render(
      <BootSequence platformSessionActive>
        <div data-testid="shell">SHELL</div>
      </BootSequence>,
    );
    expect(screen.getByTestId("shell")).toBeTruthy();
  });

  it("renders children under the e2e bypass", () => {
    mockJourney(baseState);
    render(
      <BootSequence e2eBypass>
        <div data-testid="shell">SHELL</div>
      </BootSequence>,
    );
    expect(screen.getByTestId("shell")).toBeTruthy();
  });

  it("opens billing automatically for plan_required without a plan interstitial", async () => {
    mockJourney(baseState);
    render(<BootSequence><div data-testid="shell">SHELL</div></BootSequence>);
    await waitFor(() => {
      expect(onboardingNavigation.navigate).toHaveBeenCalledExactlyOnceWith(baseState.nextAction.url);
    });
    expect(screen.queryByText("Choose your plan")).toBeNull();
    expect(screen.queryByText("View plans")).toBeNull();
    expect(screen.queryByTestId("shell")).toBeNull();
  });

  it("preserves the billing destination supplied by the journey", async () => {
    const url = "https://app.matrix-os.com/?plans=1&runtime=studio";
    mockJourney({ ...baseState, nextAction: { kind: "open_plans", url } });
    render(<BootSequence><div data-testid="shell">SHELL</div></BootSequence>);
    await waitFor(() => {
      expect(onboardingNavigation.navigate).toHaveBeenCalledExactlyOnceWith(url);
    });
  });

  it("opens the local billing entrypoint if the journey omits the plans URL", async () => {
    mockJourney({ ...baseState, nextAction: { kind: "open_plans" } });
    render(<BootSequence><div data-testid="shell">SHELL</div></BootSequence>);
    await waitFor(() => {
      expect(onboardingNavigation.navigate).toHaveBeenCalledExactlyOnceWith("/?plans=1");
    });
    expect(screen.queryByTestId("shell")).toBeNull();
  });

  it("shows a calm settling state within the window (never the paywall)", async () => {
    mockJourney({
      phase: "payment_settling",
      detail: "Activating your subscription…",
      nextAction: { kind: "wait" },
      settling: { since: "2026-06-11T12:00:00.000Z", delayed: false },
    });
    render(<BootSequence><div data-testid="shell">SHELL</div></BootSequence>);
    expect(await screen.findByText("Activating your subscription")).toBeTruthy();
    expect(screen.queryByText("Choose your plan")).toBeNull();
    expect(onboardingNavigation.navigate).not.toHaveBeenCalled();
  });

  it("escalates to support when settling is delayed", async () => {
    mockJourney({
      phase: "payment_settling",
      detail: "Your payment is taking longer than expected to confirm.",
      nextAction: { kind: "contact_support" },
      settling: { since: "2026-06-11T11:00:00.000Z", delayed: true },
    });
    render(<BootSequence><div data-testid="shell">SHELL</div></BootSequence>);
    expect(await screen.findByText("Taking longer than expected")).toBeTruthy();
    expect(screen.getByText("Contact support")).toBeTruthy();
  });

  it("shows build progress with a stage label during provisioning", async () => {
    mockJourney({
      phase: "provisioning",
      detail: "Building your Matrix computer…",
      nextAction: { kind: "wait" },
      progress: { stage: "booting", startedAt: "2026-06-11T12:00:00.000Z" },
    });
    render(<BootSequence><div data-testid="shell">SHELL</div></BootSequence>);
    expect(await screen.findByText("Building your Matrix computer")).toBeTruthy();
    expect(screen.getByText("Booting your computer")).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Build VPS" })).toBeNull();
    expect(screen.queryByText("Default installs")).toBeNull();
  });

  it("keeps a paid device return passive and retries app-session after no_runtime", async () => {
    const requests: Array<{ url: string; init?: RequestInit }> = [];
    let journeyAttempts = 0;
    let appSessionAttempts = 0;
    const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      requests.push({ url, init });
      if (url === "/api/journey?runtimeSlot=studio") {
        journeyAttempts += 1;
        const state: JourneyState = journeyAttempts === 1
          ? {
              phase: "install_choices_required",
              detail: "Choose default installs before building your Matrix computer.",
              nextAction: { kind: "choose_default_installs" },
            }
          : {
              phase: "ready",
              detail: "Your Matrix computer is ready.",
              nextAction: { kind: "open_shell" },
            };
        return Response.json(state);
      }
      if (url === "/api/auth/app-session") {
        appSessionAttempts += 1;
        return appSessionAttempts === 1
          ? Response.json({ code: "no_runtime" }, { status: 404 })
          : Response.json({ redirectTo: "/" });
      }
      return Response.json({}, { status: 500 });
    });
    vi.stubGlobal("fetch", fetchMock);
    const nativeSetTimeout = window.setTimeout.bind(window);
    vi.spyOn(window, "setTimeout").mockImplementation(((handler: TimerHandler, delay?: number, ...args: unknown[]) =>
      nativeSetTimeout(handler, delay === 4_000 ? 0 : delay, ...args)) as typeof window.setTimeout);

    render(
      <BootSequence
        completionRedirect="/?runtime=studio&device_return=%2Fauth%2Fdevice%3Fuser_code%3DBCDF-GHJK"
        runtimeSlot="studio"
        passivePostCheckout
      >
        <div data-testid="shell">SHELL</div>
      </BootSequence>,
    );

    expect(await screen.findByText("Finishing your Matrix computer")).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Build VPS" })).toBeNull();
    expect(screen.queryByText("Default installs")).toBeNull();
    await waitFor(() => expect(appSessionAttempts).toBe(2));
    expect(requests.some(({ url }) => url === "/api/auth/provision-runtime")).toBe(false);
    expect(requests.filter(({ url }) => url === "/api/auth/app-session")[0]?.init).toEqual(
      expect.objectContaining({
        method: "POST",
        body: JSON.stringify({
          redirectTo:
            "/?runtime=studio&device_return=%2Fauth%2Fdevice%3Fuser_code%3DBCDF-GHJK",
          runtime: "studio",
        }),
      }),
    );
    expect(onboardingNavigation.navigate).toHaveBeenCalledWith(
      "/?runtime=studio&device_return=%2Fauth%2Fdevice%3Fuser_code%3DBCDF-GHJK",
    );
  });

  it("lets a free owner in a device sign-in start their build and reach device approval", async () => {
    const requests: Array<{ url: string; init?: RequestInit }> = [];
    let started = false;
    const deviceReturn = "/?device_return=%2Fauth%2Fdevice%3Fuser_code%3DBCDF-GHJK";
    const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      requests.push({ url, init });
      if (url.startsWith("/api/journey")) {
        const state: JourneyState = started
          ? { phase: "ready", detail: "Your Matrix computer is ready.", nextAction: { kind: "open_shell" } }
          : { phase: "install_choices_required", detail: "Set up your free Matrix computer.", nextAction: { kind: "start_provision" } };
        return Response.json(state);
      }
      if (url === "/api/auth/provision-runtime") {
        started = true;
        return Response.json({ runtime: "metal", status: "provisioning" }, { status: 202 });
      }
      if (url === "/api/auth/app-session") return Response.json({ ok: true });
      return Response.json({}, { status: 500 });
    });
    vi.stubGlobal("fetch", fetchMock);

    render(
      <BootSequence completionRedirect={deviceReturn} passivePostCheckout>
        <div data-testid="shell">SHELL</div>
      </BootSequence>,
    );

    // The passive device path must not wait forever: it offers the free start.
    expect(await screen.findByText("Set up your free Matrix computer.")).toBeTruthy();
    expect(screen.queryByText("Finishing your Matrix computer")).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Set up" }));
    await waitFor(() => expect(requests.some(({ url }) => url === "/api/auth/provision-runtime")).toBe(true));
    const provision = requests.find(({ url }) => url === "/api/auth/provision-runtime");
    // The free plan names no tools: the server preinstalls its fixed set.
    expect(JSON.parse(String(provision?.init?.body))).toEqual({});
    // Once the build is ready, the app session carries the device return so sign-in reaches device approval.
    await waitFor(() => expect(onboardingNavigation.navigate).toHaveBeenCalledWith(deviceReturn));
    const session = requests.find(({ url }) => url === "/api/auth/app-session");
    expect(JSON.parse(String(session?.init?.body))).toEqual({ redirectTo: deviceReturn });
    expect(screen.queryByTestId("shell")).toBeNull();
  });

  it("calls a free owner's computer a computer, not a VPS, on the web install step", async () => {
    mockJourney({
      phase: "install_choices_required",
      detail: "Set up your free Matrix computer.",
      nextAction: { kind: "start_provision" },
    });

    render(<BootSequence><div data-testid="shell">SHELL</div></BootSequence>);

    fireEvent.click(await screen.findByRole("radio", { name: "TikTok" }));
    fireEvent.click(screen.getByRole("button", { name: "Continue" }));
    expect(await screen.findByRole("button", { name: "Set up" })).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Build VPS" })).toBeNull();
    expect(screen.getByText(/after your computer is ready\.$/)).toBeTruthy();
    expect(screen.queryByText(/VPS/)).toBeNull();
  });

  it("shows a free owner the fixed preinstalls instead of the agent selector and starts with no tools named", async () => {
    const fetchMock = mockJourney({
      phase: "install_choices_required",
      detail: "Set up your free Matrix computer.",
      nextAction: { kind: "start_provision" },
    });

    render(<BootSequence><div data-testid="shell">SHELL</div></BootSequence>);

    fireEvent.click(await screen.findByRole("radio", { name: "TikTok" }));
    fireEvent.click(screen.getByRole("button", { name: "Continue" }));
    await screen.findByRole("button", { name: "Set up" });
    expect(screen.queryByRole("list", { name: "Coding agents" })).toBeNull();
    expect(screen.queryByRole("checkbox")).toBeNull();
    expect(screen.queryByText(/any combination, including none/)).toBeNull();
    expect(screen.getByText(
      "Claude Code and Codex come preinstalled on your free computer. You can install OpenCode or Pi later from the Terminal’s + menu.",
    )).toBeTruthy();
    // Number keys do not toggle a hidden selection.
    fireEvent.keyDown(window, { key: "3" });

    fireEvent.click(screen.getByRole("button", { name: "Set up" }));
    await waitFor(() => expect(fetchMock.mock.calls.some(([url]) => String(url) === "/api/auth/provision-runtime")).toBe(true));
    const provision = fetchMock.mock.calls.find(([url]) => String(url) === "/api/auth/provision-runtime");
    expect(JSON.parse(String(provision?.[1]?.body))).toEqual({});
  });

  it("tells a free owner their computer sleeps when idle (ENG-520)", async () => {
    mockJourney({
      phase: "install_choices_required",
      detail: "Set up your free Matrix computer.",
      nextAction: { kind: "start_provision" },
    });
    const { FREE_PLAN_COPY } = await import("../../packages/contracts/src/free-plan-copy.js");

    render(<BootSequence><div data-testid="shell">SHELL</div></BootSequence>);

    fireEvent.click(await screen.findByRole("radio", { name: "TikTok" }));
    fireEvent.click(screen.getByRole("button", { name: "Continue" }));
    await screen.findByRole("button", { name: "Set up" });
    expect(screen.getByText(FREE_PLAN_COPY.sleep)).toBeTruthy();
  });

  it.each([
    ["a full free plan", () => Response.json({ error: "Free capacity is full", code: "busy" }, { status: 503 }), "capacityFull"],
    ["another refusal", () => new Response("upstream provider secret", { status: 503 }), "setupRetry"],
  ] as const)("explains %s to a free owner without calling it a VPS (ENG-520)", async (_label, provision, message) => {
    const journeyState: JourneyState = {
      phase: "install_choices_required",
      detail: "Set up your free Matrix computer.",
      nextAction: { kind: "start_provision" },
    };
    vi.stubGlobal("fetch", vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url.includes("/api/journey")) {
        return new Response(JSON.stringify(journeyState), { status: 200, headers: { "content-type": "application/json" } });
      }
      if (url === "/api/auth/provision-runtime") return provision();
      return new Response("{}", { status: 500 });
    }));
    const { FREE_PLAN_COPY } = await import("../../packages/contracts/src/free-plan-copy.js");

    render(<BootSequence><div data-testid="shell">SHELL</div></BootSequence>);
    fireEvent.click(await screen.findByRole("radio", { name: "TikTok" }));
    fireEvent.click(screen.getByRole("button", { name: "Continue" }));
    fireEvent.click(await screen.findByRole("button", { name: "Set up" }));

    expect((await screen.findByRole("alert")).textContent).toBe(FREE_PLAN_COPY[message]);
    expect(screen.queryByText(/VPS|upstream provider secret/)).toBeNull();
  });

  it("keeps the paid VPS wording on the web install step", async () => {
    mockJourney({
      phase: "install_choices_required",
      detail: "Choose default installs before building your Matrix computer.",
      nextAction: { kind: "choose_default_installs" },
    });

    render(<BootSequence><div data-testid="shell">SHELL</div></BootSequence>);

    await answerAcquisitionSource();
    expect(screen.getByText("Choose command-line agents to preinstall on this VPS.")).toBeTruthy();
    expect(screen.getByText(/after the VPS is ready\.$/)).toBeTruthy();
  });

  it("stops automatic app-session retries on a permanent client error", async () => {
    let appSessionAttempts = 0;
    vi.stubGlobal("fetch", vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url.includes("/api/journey")) {
        return Response.json({
          phase: "ready",
          detail: "Your Matrix computer is ready.",
          nextAction: { kind: "open_shell" },
        } satisfies JourneyState);
      }
      if (url === "/api/auth/app-session") {
        appSessionAttempts += 1;
        return Response.json({ error: "Validation error" }, { status: 400 });
      }
      return Response.json({}, { status: 500 });
    }));

    render(
      <BootSequence
        completionRedirect="/?device_return=%2Fauth%2Fdevice%3Fuser_code%3DBCDF-GHJK"
        runtimeSlot="Bad Slot!"
        passivePostCheckout
      >
        <div data-testid="shell">SHELL</div>
      </BootSequence>,
    );

    expect((await screen.findByRole("alert")).textContent).toContain(
      "Matrix couldn’t finish connecting this browser session.",
    );
    expect(appSessionAttempts).toBe(1);
    expect(screen.queryByRole("button", { name: "Build VPS" })).toBeNull();
  });

  it("enters passive journey reconciliation after provisioning returns 202", async () => {
    let provisioningAccepted = false;
    const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      if (url.includes("/api/journey")) {
        const journeyState: JourneyState = provisioningAccepted
          ? {
              phase: "provisioning",
              detail: "Building your Matrix computer…",
              nextAction: { kind: "wait" },
              progress: { stage: "creating_server", startedAt: "2026-08-31T12:00:00.000Z" },
            }
          : {
              phase: "install_choices_required",
              detail: "Choose default installs before building your Matrix computer.",
              nextAction: { kind: "choose_default_installs" },
            };
        return new Response(JSON.stringify(journeyState), { status: 200, headers: { "content-type": "application/json" } });
      }
      if (url === "/api/auth/provision-runtime") {
        provisioningAccepted = true;
        return new Response("{}", { status: 202, headers: { "content-type": "application/json" } });
      }
      return new Response("{}", { status: 500 });
    });
    vi.stubGlobal("fetch", fetchMock);
    const timeoutSpy = vi.spyOn(window, "setTimeout");

    render(<BootSequence><div data-testid="shell">SHELL</div></BootSequence>);

    expect((await screen.findByRole("button", { name: "Default installs" })).getAttribute("aria-current")).toBe("page");
    expect(screen.getByRole("heading", { name: "How did you hear about Matrix?" })).toBeTruthy();
    await answerAcquisitionSource();
    for (const label of ["Codex", "Claude Code", "OpenCode", "Pi"]) {
      expect(screen.getByRole("checkbox", { name: label })).toHaveProperty("checked", true);
    }
    for (const label of ["Codex", "Claude Code", "OpenCode", "Pi"]) {
      fireEvent.click(screen.getByRole("checkbox", { name: label }));
    }
    expect((screen.getByRole("button", { name: "Build VPS" }) as HTMLButtonElement).disabled).toBe(false);
    timeoutSpy.mockClear();
    fireEvent.click(screen.getByRole("button", { name: "Build VPS" }));

    await waitFor(() =>
      expect(fetchMock).toHaveBeenCalledWith(
        "/api/auth/provision-runtime",
        expect.objectContaining({
          method: "POST",
          body: JSON.stringify({ developerTools: [] }),
        }),
      ),
    );
    expect(await screen.findByText("Building your Matrix computer")).toBeTruthy();
    expect(screen.getByText("Creating your Matrix computer")).toBeTruthy();
    expect(screen.queryByText("Creating your server")).toBeNull();
    expect(fetchMock.mock.calls.some(([url]) => String(url) === "/api/auth/app-session")).toBe(false);
    expect(onboardingNavigation.navigate).not.toHaveBeenCalled();
    expect(timeoutSpy.mock.calls.some(([, delay]) => delay === 8_000)).toBe(false);
    expect(screen.queryByText(/Starting|Preparing|Loading your Matrix computer/i)).toBeNull();
  });

  it("creates a web app session only after an accepted build becomes ready", async () => {
    let provisioningAccepted = false;
    let postAcceptJourneyAttempts = 0;
    let appSessionAttempts = 0;
    const fetchMock = vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url.includes("/api/journey")) {
        if (!provisioningAccepted) {
          return Response.json({
            phase: "install_choices_required",
            detail: "Choose default installs before building your Matrix computer.",
            nextAction: { kind: "choose_default_installs" },
          } satisfies JourneyState);
        }
        postAcceptJourneyAttempts += 1;
        return Response.json(postAcceptJourneyAttempts === 1
          ? {
              phase: "provisioning",
              detail: "Building your Matrix computer…",
              nextAction: { kind: "wait" },
            } satisfies JourneyState
          : {
              phase: "ready",
              detail: "Your Matrix computer is ready.",
              nextAction: { kind: "open_shell" },
            } satisfies JourneyState);
      }
      if (url === "/api/auth/provision-runtime") {
        provisioningAccepted = true;
        return Response.json({ status: "provisioning" }, { status: 202 });
      }
      if (url === "/api/auth/app-session") {
        appSessionAttempts += 1;
        return appSessionAttempts === 1
          ? Response.json({ code: "no_runtime" }, { status: 404 })
          : Response.json({ redirectTo: "/" });
      }
      return Response.json({}, { status: 500 });
    });
    vi.stubGlobal("fetch", fetchMock);
    const nativeSetTimeout = window.setTimeout.bind(window);
    vi.spyOn(window, "setTimeout").mockImplementation(((handler: TimerHandler, delay?: number, ...args: unknown[]) =>
      nativeSetTimeout(handler, delay === 4_000 ? 0 : delay, ...args)) as typeof window.setTimeout);

    render(<BootSequence><div data-testid="shell">SHELL</div></BootSequence>);
    await answerAcquisitionSource();
    fireEvent.click(screen.getByRole("button", { name: "Build VPS" }));

    await waitFor(() => expect(appSessionAttempts).toBe(2));
    expect(fetchMock.mock.calls.filter(([url]) => String(url) === "/api/auth/provision-runtime")).toHaveLength(1);
    expect(onboardingNavigation.navigate).toHaveBeenCalledWith("/");
    expect(screen.queryByRole("button", { name: "Build VPS" })).toBeNull();
  });

  it("reconciles journey state instead of reporting failure after an ambiguous provisioning timeout", async () => {
    let provisionTimedOut = false;
    let staleRefreshCompleted = false;
    const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      if (url.includes("/api/journey")) {
        const state: JourneyState = provisionTimedOut && staleRefreshCompleted
          ? {
              phase: "provisioning",
              detail: "Building your Matrix computer…",
              nextAction: { kind: "wait" },
              progress: { stage: "creating_server", startedAt: "2026-08-15T11:04:17.965Z" },
            }
          : {
              phase: "install_choices_required",
              detail: "Choose default installs before building your Matrix computer.",
              nextAction: { kind: "choose_default_installs" },
            };
        if (provisionTimedOut && !staleRefreshCompleted) {
          return await new Promise<Response>((resolve, reject) => {
            const timer = window.setTimeout(() => {
              staleRefreshCompleted = true;
              resolve(Response.json(state));
            }, 1_500);
            init?.signal?.addEventListener("abort", () => {
              window.clearTimeout(timer);
              reject(new DOMException("The operation was aborted", "AbortError"));
            }, { once: true });
          });
        }
        return new Response(JSON.stringify(state), {
          status: 200,
          headers: { "content-type": "application/json" },
        });
      }
      if (url === "/api/auth/provision-runtime") {
        provisionTimedOut = true;
        throw new DOMException("The operation timed out", "TimeoutError");
      }
      return new Response("{}", { status: 500 });
    });
    vi.stubGlobal("fetch", fetchMock);

    render(<BootSequence><div data-testid="shell">SHELL</div></BootSequence>);
    await answerAcquisitionSource();
    fireEvent.click(await screen.findByRole("button", { name: "Build VPS" }));

    expect(await screen.findByText("Building your Matrix computer", {}, { timeout: 8_000 })).toBeTruthy();
    expect(screen.queryByRole("alert")).toBeNull();
    // The chooser shows the building state before it asks for the journey again.
    await waitFor(() => expect(fetchMock.mock.calls.filter(([url]) => String(url).includes("/api/journey")).length).toBeGreaterThan(1));
  });

  it("accepts only a recognized provisioning conflict before passive reconciliation", async () => {
    let conflictAccepted = false;
    const fetchMock = vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url.includes("/api/journey")) {
        const journeyState: JourneyState = conflictAccepted
          ? {
              phase: "provisioning",
              detail: "Building your Matrix computer…",
              nextAction: { kind: "wait" },
            }
          : {
              phase: "install_choices_required",
              detail: "Choose default installs before building your Matrix computer.",
              nextAction: { kind: "choose_default_installs" },
            };
        return new Response(JSON.stringify(journeyState), { status: 200, headers: { "content-type": "application/json" } });
      }
      if (url === "/api/auth/provision-runtime") {
        conflictAccepted = true;
        return new Response(JSON.stringify({ code: "provisioning_conflict" }), { status: 409, headers: { "content-type": "application/json" } });
      }
      return new Response("{}", { status: 500 });
    });
    vi.stubGlobal("fetch", fetchMock);

    render(<BootSequence><div data-testid="shell">SHELL</div></BootSequence>);
    await answerAcquisitionSource();
    fireEvent.click(await screen.findByRole("button", { name: "Build VPS" }));

    expect(await screen.findByText("Building your Matrix computer")).toBeTruthy();
    expect(fetchMock.mock.calls.some(([url]) => String(url) === "/api/auth/app-session")).toBe(false);
    expect(onboardingNavigation.navigate).not.toHaveBeenCalled();
  });

  it("stays on the chooser with the approved retry error when provisioning is rejected", async () => {
    const journeyState: JourneyState = {
      phase: "install_choices_required",
      detail: "Choose default installs before building your Matrix computer.",
      nextAction: { kind: "choose_default_installs" },
    };
    vi.stubGlobal("fetch", vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url.includes("/api/journey")) {
        return new Response(JSON.stringify(journeyState), { status: 200, headers: { "content-type": "application/json" } });
      }
      if (url === "/api/auth/provision-runtime") {
        return new Response("upstream provider secret", { status: 503 });
      }
      return new Response("{}", { status: 500 });
    }));

    render(<BootSequence><div data-testid="shell">SHELL</div></BootSequence>);
    await answerAcquisitionSource();
    fireEvent.click(await screen.findByRole("button", { name: "Build VPS" }));

    expect((await screen.findByRole("alert")).textContent).toContain("Matrix could not start building this VPS. Try again.");
    expect((screen.getByRole("button", { name: "Build VPS" }) as HTMLButtonElement).disabled).toBe(false);
    expect(screen.queryByText("upstream provider secret")).toBeNull();
    expect(onboardingNavigation.navigate).not.toHaveBeenCalled();
  });

  it("offers retry on a retryable failure and calls retry-provision", async () => {
    const fetchMock = mockJourney({
      phase: "provisioning_failed",
      detail: "Setting up your computer ran into a problem.",
      nextAction: { kind: "retry_provision" },
      failure: { retryable: true, attempt: 1 },
    });
    render(<BootSequence><div data-testid="shell">SHELL</div></BootSequence>);
    const retry = await screen.findByText("Retry setup");
    fireEvent.click(retry);
    await waitFor(() => {
      expect(fetchMock.mock.calls.some((c) => String(c[0]).includes("/api/journey/retry-provision"))).toBe(true);
    });
  });

  it("shows support (no retry) once retries are exhausted", async () => {
    mockJourney({
      phase: "provisioning_failed",
      detail: "We could not set up your computer after several attempts.",
      nextAction: { kind: "contact_support" },
      failure: { retryable: false, attempt: 3 },
    });
    render(<BootSequence><div data-testid="shell">SHELL</div></BootSequence>);
    expect(await screen.findByText("Setup needs attention")).toBeTruthy();
    expect(screen.getByText("Contact support")).toBeTruthy();
    expect(screen.queryByText("Retry setup")).toBeNull();
  });

  it("hands off to the shell on first_run (Desktop owns first-run UI)", async () => {
    mockJourney({ phase: "first_run", detail: "Finish setting up.", nextAction: { kind: "begin_first_run" } });
    render(<BootSequence><div data-testid="shell">SHELL</div></BootSequence>);
    expect(await screen.findByTestId("shell")).toBeTruthy();
  });

  it("renders the shell when ready", async () => {
    mockJourney({ phase: "ready", detail: "Your Matrix computer is ready.", nextAction: { kind: "open_shell", url: "https://app.matrix-os.com/" } });
    render(<BootSequence><div data-testid="shell">SHELL</div></BootSequence>);
    expect(await screen.findByTestId("shell")).toBeTruthy();
  });

  it("shows an unreachable state on a 503 (never guesses a phase)", async () => {
    mockJourney(baseState, 503);
    render(<BootSequence><div data-testid="shell">SHELL</div></BootSequence>);
    expect(await screen.findByText("We can’t reach Matrix right now.")).toBeTruthy();
    expect(screen.queryByTestId("shell")).toBeNull();
    expect(onboardingNavigation.navigate).not.toHaveBeenCalled();
  });

  it("re-authenticates (does not loop) when the journey returns 401", async () => {
    const fetchMock = mockJourney(baseState, 401);
    render(<BootSequence><div data-testid="shell">SHELL</div></BootSequence>);
    expect(await screen.findByTestId("redirect-to-sign-in")).toBeTruthy();
    expect(onboardingNavigation.navigate).not.toHaveBeenCalled();
    // Stops polling under persistent auth failure: exactly one journey fetch.
    const journeyCalls = fetchMock.mock.calls.filter((c) => String(c[0]).includes("/api/journey"));
    expect(journeyCalls).toHaveLength(1);
  });

  it("redirects a signed-out user to sign-in instead of spinning forever", async () => {
    clerkState.isSignedIn = false;
    mockJourney(baseState);
    render(<BootSequence><div data-testid="shell">SHELL</div></BootSequence>);
    expect(await screen.findByTestId("redirect-to-sign-in")).toBeTruthy();
    expect(screen.queryByTestId("shell")).toBeNull();
  });

  it("keeps a signed-in account_required phase out of the Clerk redirect loop", async () => {
    mockJourney({ phase: "account_required", detail: "Create your account.", nextAction: { kind: "none" } });
    render(<BootSequence><div data-testid="shell">SHELL</div></BootSequence>);
    expect(await screen.findByText("Finishing account setup")).toBeTruthy();
    expect(screen.getByText("Try again")).toBeTruthy();
    expect(screen.getByText("Contact support")).toBeTruthy();
    expect(screen.queryByTestId("redirect-to-sign-in")).toBeNull();
    expect(screen.queryByTestId("shell")).toBeNull();
  });

  describe("after the build request is accepted (ENG-520)", () => {
    const freeInstalls: JourneyState = {
      phase: "install_choices_required",
      detail: "Set up your free Matrix computer.",
      nextAction: { kind: "start_provision" },
    };
    const paidInstalls: JourneyState = {
      phase: "install_choices_required",
      detail: "Choose default installs before building your Matrix computer.",
      nextAction: { kind: "choose_default_installs" },
    };
    const provisioning: JourneyState = {
      phase: "provisioning",
      detail: "Building your Matrix computer…",
      nextAction: { kind: "wait" },
      progress: { stage: "booting", startedAt: "2026-11-30T12:00:00.000Z" },
    };

    beforeEach(() => {
      vi.useFakeTimers({ shouldAdvanceTime: true, toFake: ["setTimeout", "clearTimeout"] });
    });
    afterEach(() => {
      vi.useRealTimers();
    });

    // The platform accepted the build (202) but its journey still reads
    // install_choices_required: a slow free metal start.
    function slowJourneyFetch(installs: JourneyState) {
      const state = { journey: installs };
      const fetchMock = vi.fn(async (input: RequestInfo | URL) => {
        const url = String(input);
        if (url.includes("/api/journey")) return Response.json(state.journey);
        if (url === "/api/auth/provision-runtime") return Response.json({ status: "provisioning" }, { status: 202 });
        return Response.json({}, { status: 500 });
      });
      vi.stubGlobal("fetch", fetchMock);
      return { fetchMock, state };
    }
    const journeyCalls = (fetchMock: ReturnType<typeof vi.fn>) =>
      fetchMock.mock.calls.filter(([url]) => String(url).includes("/api/journey")).length;
    const provisionBodies = (fetchMock: ReturnType<typeof vi.fn>) =>
      fetchMock.mock.calls.filter(([url]) => String(url) === "/api/auth/provision-runtime").map(([, init]) => String(init?.body));

    it.each([
      ["a free owner", freeInstalls, "Set up", "{}"],
      ["a paid owner", paidInstalls, "Build VPS", JSON.stringify({ developerTools: ["codex", "claude-code", "opencode", "pi"] })],
    ] as const)("keeps %s on the build screen while the journey is slow, never back on the acquisition question", async (_who, installs, buildLabel, body) => {
      const { fetchMock, state } = slowJourneyFetch(installs);

      render(<BootSequence><div data-testid="shell">SHELL</div></BootSequence>);
      fireEvent.click(await screen.findByRole("radio", { name: "TikTok" }));
      fireEvent.click(screen.getByRole("button", { name: "Continue" }));
      fireEvent.click(await screen.findByRole("button", { name: buildLabel }));

      expect(await screen.findByText("Building your Matrix computer")).toBeTruthy();
      const callsBeforeWait = journeyCalls(fetchMock);

      // Past the old 30 s window: still building, still polling, no error.
      await vi.advanceTimersByTimeAsync(31_000);
      expect(screen.queryByRole("heading", { name: "How did you hear about Matrix?" })).toBeNull();
      expect(screen.queryByRole("button", { name: buildLabel })).toBeNull();
      expect(screen.getByText("Building your Matrix computer")).toBeTruthy();
      expect(screen.queryByRole("alert")).toBeNull();
      expect(journeyCalls(fetchMock)).toBeGreaterThan(callsBeforeWait);

      // A real stall: a visible, generic, retryable error on the same screen.
      await vi.advanceTimersByTimeAsync(120_000);
      const alert = await screen.findByRole("alert");
      expect(alert.textContent).toContain("Matrix has not started your computer yet.");
      expect(screen.queryByText(/VPS/)).toBeNull();
      expect(screen.queryByRole("heading", { name: "How did you hear about Matrix?" })).toBeNull();

      fireEvent.click(screen.getByRole("button", { name: "Try again" }));
      await waitFor(() => expect(provisionBodies(fetchMock)).toEqual([body, body]));
      await waitFor(() => expect(screen.queryByRole("alert")).toBeNull());

      // The journey catches up: the stage shows, with no question in between.
      state.journey = provisioning;
      await vi.advanceTimersByTimeAsync(4_500);
      expect(await screen.findByText("Booting your computer")).toBeTruthy();
      expect(screen.queryByRole("heading", { name: "How did you hear about Matrix?" })).toBeNull();
    });

    it("does not ask the acquisition question twice if the install step is shown again", async () => {
      let provisionCalls = 0;
      vi.stubGlobal("fetch", vi.fn(async (input: RequestInfo | URL) => {
        const url = String(input);
        if (url.includes("/api/journey")) return Response.json(freeInstalls);
        if (url === "/api/auth/provision-runtime") {
          provisionCalls += 1;
          // First start times out with no answer; the owner then gets the step again.
          if (provisionCalls === 1) throw new DOMException("The operation timed out", "TimeoutError");
          return Response.json({ error: "Free capacity is full", code: "busy" }, { status: 503 });
        }
        return Response.json({}, { status: 500 });
      }));

      render(<BootSequence><div data-testid="shell">SHELL</div></BootSequence>);
      fireEvent.click(await screen.findByRole("radio", { name: "TikTok" }));
      fireEvent.click(screen.getByRole("button", { name: "Continue" }));
      fireEvent.click(await screen.findByRole("button", { name: "Set up" }));
      expect(await screen.findByText("Building your Matrix computer")).toBeTruthy();

      await vi.advanceTimersByTimeAsync(151_000);
      fireEvent.click(await screen.findByRole("button", { name: "Try again" }));

      // A refused retry returns to the install step with its error, not to the question.
      const { FREE_PLAN_COPY } = await import("../../packages/contracts/src/free-plan-copy.js");
      expect((await screen.findByRole("alert")).textContent).toBe(FREE_PLAN_COPY.capacityFull);
      expect(screen.queryByRole("heading", { name: "How did you hear about Matrix?" })).toBeNull();
    });
  });

  it("gives a full free plan a Try again action that starts setup again (ENG-520)", async () => {
    let provisionCalls = 0;
    vi.stubGlobal("fetch", vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url.includes("/api/journey")) {
        return Response.json(provisionCalls > 1
          ? { phase: "provisioning", detail: "Building your Matrix computer…", nextAction: { kind: "wait" } }
          : { phase: "install_choices_required", detail: "Set up your free Matrix computer.", nextAction: { kind: "start_provision" } });
      }
      if (url === "/api/auth/provision-runtime") {
        provisionCalls += 1;
        return provisionCalls === 1
          ? Response.json({ error: "Free capacity is full", code: "busy" }, { status: 503 })
          : Response.json({ status: "provisioning" }, { status: 202 });
      }
      return Response.json({}, { status: 500 });
    }));

    render(<BootSequence><div data-testid="shell">SHELL</div></BootSequence>);
    fireEvent.click(await screen.findByRole("radio", { name: "TikTok" }));
    fireEvent.click(screen.getByRole("button", { name: "Continue" }));
    fireEvent.click(await screen.findByRole("button", { name: "Set up" }));
    await screen.findByRole("alert");

    fireEvent.click(screen.getByRole("button", { name: "Try again" }));
    expect(await screen.findByText("Building your Matrix computer")).toBeTruthy();
    expect(provisionCalls).toBe(2);
  });
});
