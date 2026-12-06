// @vitest-environment jsdom

import React from "react";
import { act, cleanup, fireEvent, render, renderHook, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const clerkState = vi.hoisted(() => ({
  getToken: vi.fn(async () => "clerk-token"),
}));

vi.mock("@clerk/nextjs", () => ({
  useAuth: () => ({ isLoaded: true, isSignedIn: true, getToken: clerkState.getToken }),
  RedirectToSignIn: () => <div data-testid="redirect-to-sign-in">redirecting to sign in</div>,
}));

vi.mock("@/lib/onboarding-navigation", () => ({
  navigateForOnboarding: vi.fn(),
}));

vi.mock("@/components/UserButton", () => ({
  UserButton: () => <button type="button">Account menu</button>,
}));

import { GuardianHelpCard } from "../../shell/src/components/onboarding/GuardianHelpCard";
import { GuardianNotice } from "../../shell/src/components/onboarding/GuardianNotice";
import {
  GUARDIAN_NOTICE_DISMISSED_KEY,
  resetGuardianNoticeMemoryForTests,
} from "../../shell/src/components/onboarding/guardian-notice-preference";
import { GuardianOnboardingLayer } from "../../shell/src/components/onboarding/GuardianOnboardingLayer";
import { BootSequence } from "../../shell/src/components/BootSequence";
import { useJourney, type JourneyState } from "../../shell/src/hooks/useJourney";

const MESSAGE_ID = "gmsg_0123456789abcdef0123456789abcdef";
const DISMISS_URL = `/api/journey/guardian-message/${MESSAGE_ID}/dismiss`;
const MUTE_URL = "/api/journey/guardian-mute";
const NOTICE_COPY = "Matrix watches for setup problems and may send you tips. You can turn this off in Settings.";

const message = {
  id: MESSAGE_ID,
  text: "Your payment is still settling. **Hold on** <b>a minute</b> https://example.com",
  createdAt: "2026-12-03T10:00:00.000Z",
  dismissible: true as const,
};

type Responder = (url: string, init?: RequestInit) => Response | Promise<Response>;

function stubFetch(responder: Responder) {
  const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = typeof input === "string" ? input : input.toString();
    return responder(url, init);
  });
  vi.stubGlobal("fetch", fetchMock);
  return fetchMock;
}

function postedUrls(fetchMock: ReturnType<typeof stubFetch>): string[] {
  return fetchMock.mock.calls
    .filter(([, init]) => init?.method === "POST")
    .map(([input]) => (typeof input === "string" ? input : input.toString()));
}

const noContent = () => new Response(null, { status: 204 });
const unavailable = () => new Response(JSON.stringify({ error: "guardian_unavailable" }), { status: 503 });

function renderCard(onResolved = vi.fn()) {
  render(<GuardianHelpCard message={message} onResolved={onResolved} />);
  return onResolved;
}

describe("GuardianHelpCard", () => {
  beforeEach(() => {
    clerkState.getToken.mockClear();
  });
  afterEach(() => {
    cleanup();
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  it("shows the tip as plain text in a named region", () => {
    stubFetch(noContent);
    renderCard();
    const region = screen.getByRole("region", { name: "Setup tip from Matrix" });
    expect(within(region).getByText(message.text)).toBeTruthy();
    expect(region.querySelector("b")).toBeNull();
    expect(region.querySelector("a")).toBeNull();
    expect(region.querySelector("strong")).toBeNull();
  });

  it("dismisses through the platform and hides only after the server confirms", async () => {
    const fetchMock = stubFetch(noContent);
    const onResolved = renderCard();
    fireEvent.click(screen.getByRole("button", { name: "Got it" }));
    await waitFor(() => expect(onResolved).toHaveBeenCalledTimes(1));
    expect(postedUrls(fetchMock)).toEqual([DISMISS_URL]);
    const init = fetchMock.mock.calls[0]?.[1];
    expect(new Headers(init?.headers).get("Authorization")).toBe("Bearer clerk-token");
    expect(init?.credentials).toBe("include");
    expect(init?.signal).toBeInstanceOf(AbortSignal);
    expect(screen.queryByRole("region", { name: "Setup tip from Matrix" })).toBeNull();
  });

  it("keeps Enter and digit keys on its buttons from reaching page shortcuts such as Build", async () => {
    const fetchMock = stubFetch(noContent);
    const pageShortcut = vi.fn();
    window.addEventListener("keydown", pageShortcut);
    try {
      const onResolved = renderCard();
      for (const name of ["Got it", "Stop these tips"]) {
        const button = screen.getByRole("button", { name });
        fireEvent.keyDown(button, { key: "Enter" });
        fireEvent.keyDown(button, { key: "1" });
      }
      expect(pageShortcut).not.toHaveBeenCalled();
      // Escape still reaches the page so an open panel can close.
      fireEvent.keyDown(screen.getByRole("button", { name: "Got it" }), { key: "Escape" });
      expect(pageShortcut).toHaveBeenCalledTimes(1);
      // The browser turns Enter on a focused button into a click: that dismisses the tip.
      fireEvent.click(screen.getByRole("button", { name: "Got it" }));
      await waitFor(() => expect(onResolved).toHaveBeenCalledTimes(1));
      expect(postedUrls(fetchMock)).toEqual([DISMISS_URL]);
    } finally {
      window.removeEventListener("keydown", pageShortcut);
    }
  });

  it("keeps the card and shows a generic error when dismiss fails", async () => {
    stubFetch(unavailable);
    const onResolved = renderCard();
    fireEvent.click(screen.getByRole("button", { name: "Got it" }));
    const alert = await screen.findByRole("alert");
    expect(alert.textContent).toBe("We couldn't update this tip. Try again.");
    expect(alert.textContent).not.toContain("guardian_unavailable");
    expect(screen.getByRole("region", { name: "Setup tip from Matrix" })).toBeTruthy();
    expect(screen.getByText(message.text)).toBeTruthy();
    expect(onResolved).toHaveBeenCalledTimes(1);
    expect((screen.getByRole("button", { name: "Got it" }) as HTMLButtonElement).disabled).toBe(false);
  });

  it("keeps the card when the dismiss request throws", async () => {
    stubFetch(() => {
      throw new TypeError("network down");
    });
    const onResolved = renderCard();
    fireEvent.click(screen.getByRole("button", { name: "Got it" }));
    expect((await screen.findByRole("alert")).textContent).toBe("We couldn't update this tip. Try again.");
    expect(screen.getByText(message.text)).toBeTruthy();
    expect(onResolved).toHaveBeenCalledTimes(1);
  });

  it("refreshes the journey on a 404 and keeps the card meanwhile", async () => {
    stubFetch(() => new Response(JSON.stringify({ error: "Not found" }), { status: 404 }));
    const onResolved = renderCard();
    fireEvent.click(screen.getByRole("button", { name: "Got it" }));
    await screen.findByRole("alert");
    expect(onResolved).toHaveBeenCalledTimes(1);
    expect(screen.getByRole("region", { name: "Setup tip from Matrix" })).toBeTruthy();
  });

  it("disables both actions while a request is in flight", async () => {
    let release: (response: Response) => void = () => {};
    stubFetch(() => new Promise<Response>((resolve) => { release = resolve; }));
    const onResolved = renderCard();
    fireEvent.click(screen.getByRole("button", { name: "Got it" }));
    await waitFor(() => {
      expect((screen.getByRole("button", { name: "Got it" }) as HTMLButtonElement).disabled).toBe(true);
    });
    expect((screen.getByRole("button", { name: "Stop these tips" }) as HTMLButtonElement).disabled).toBe(true);
    await act(async () => { release(noContent()); });
    await waitFor(() => expect(onResolved).toHaveBeenCalledTimes(1));
  });

  it("mutes tips and then dismisses the message", async () => {
    const fetchMock = stubFetch(noContent);
    const onResolved = renderCard();
    fireEvent.click(screen.getByRole("button", { name: "Stop these tips" }));
    await waitFor(() => expect(onResolved).toHaveBeenCalledTimes(1));
    expect(postedUrls(fetchMock)).toEqual([MUTE_URL, DISMISS_URL]);
    expect(JSON.parse(String(fetchMock.mock.calls[0]?.[1]?.body))).toEqual({ muted: true });
  });

  it("does not dismiss when mute fails, and keeps the card", async () => {
    const fetchMock = stubFetch((url) => (url === MUTE_URL ? unavailable() : noContent()));
    const onResolved = renderCard();
    fireEvent.click(screen.getByRole("button", { name: "Stop these tips" }));
    await screen.findByRole("alert");
    expect(postedUrls(fetchMock)).toEqual([MUTE_URL]);
    expect(screen.getByText(message.text)).toBeTruthy();
    expect(onResolved).toHaveBeenCalledTimes(1);
  });

  it("keeps the card when mute succeeds but dismiss fails", async () => {
    const fetchMock = stubFetch((url) => (url === MUTE_URL ? noContent() : unavailable()));
    const onResolved = renderCard();
    fireEvent.click(screen.getByRole("button", { name: "Stop these tips" }));
    await screen.findByRole("alert");
    expect(postedUrls(fetchMock)).toEqual([MUTE_URL, DISMISS_URL]);
    expect(screen.getByText(message.text)).toBeTruthy();
    expect(onResolved).toHaveBeenCalledTimes(1);
  });
});

function resetNotice(): void {
  window.localStorage.clear();
  resetGuardianNoticeMemoryForTests();
}

describe("GuardianNotice", () => {
  beforeEach(resetNotice);
  afterEach(() => {
    cleanup();
    vi.restoreAllMocks();
  });

  it("uses the exact notice copy", () => {
    render(<GuardianNotice />);
    expect(within(screen.getByRole("note")).getByText(NOTICE_COPY)).toBeTruthy();
  });

  it("closes and stays closed for this browser", () => {
    render(<GuardianNotice />);
    fireEvent.click(screen.getByRole("button", { name: "Dismiss setup tips notice" }));
    expect(screen.queryByRole("note")).toBeNull();
    expect(window.localStorage.getItem(GUARDIAN_NOTICE_DISMISSED_KEY)).toBe("1");
    cleanup();
    render(<GuardianNotice />);
    expect(screen.queryByRole("note")).toBeNull();
  });

  it("keeps Enter on its dismiss button from reaching page shortcuts such as Build", () => {
    const pageShortcut = vi.fn();
    window.addEventListener("keydown", pageShortcut);
    try {
      render(<GuardianNotice />);
      const button = screen.getByRole("button", { name: "Dismiss setup tips notice" });
      fireEvent.keyDown(button, { key: "Enter" });
      expect(pageShortcut).not.toHaveBeenCalled();
      fireEvent.keyDown(button, { key: "Escape" });
      expect(pageShortcut).toHaveBeenCalledTimes(1);
      fireEvent.click(button);
      expect(screen.queryByRole("note")).toBeNull();
    } finally {
      window.removeEventListener("keydown", pageShortcut);
    }
  });

  it("remembers the close in memory when localStorage throws", () => {
    vi.spyOn(Storage.prototype, "getItem").mockImplementation(() => {
      throw new DOMException("blocked", "SecurityError");
    });
    vi.spyOn(Storage.prototype, "setItem").mockImplementation(() => {
      throw new DOMException("blocked", "SecurityError");
    });
    vi.spyOn(console, "warn").mockImplementation(() => {});
    render(<GuardianNotice />);
    fireEvent.click(screen.getByRole("button", { name: "Dismiss setup tips notice" }));
    expect(screen.queryByRole("note")).toBeNull();
    cleanup();
    render(<GuardianNotice />);
    expect(screen.queryByRole("note")).toBeNull();
  });
});

function stubViewport(narrow: boolean): void {
  vi.stubGlobal("matchMedia", (query: string) => ({
    matches: narrow && query === "(max-width: 639px)",
    media: query,
    addEventListener: () => {},
    removeEventListener: () => {},
  }));
}

describe("GuardianOnboardingLayer", () => {
  beforeEach(resetNotice);
  afterEach(() => {
    cleanup();
    vi.unstubAllGlobals();
  });

  const base: JourneyState = {
    phase: "provisioning",
    detail: "Building",
    nextAction: { kind: "wait" },
  };

  it.each(["account_required", "plan_required", "payment_settling", "install_choices_required", "provisioning"] as const)(
    "shows the notice on the %s screen",
    (phase) => {
      render(<GuardianOnboardingLayer state={{ ...base, phase }} onResolved={vi.fn()} />);
      expect(screen.getByText(NOTICE_COPY)).toBeTruthy();
    },
  );

  it.each(["provisioning_failed", "first_run", "ready"] as const)("hides the notice on the %s screen", (phase) => {
    render(<GuardianOnboardingLayer state={{ ...base, phase }} onResolved={vi.fn()} />);
    expect(screen.queryByText(NOTICE_COPY)).toBeNull();
  });

  it("renders the card outside the page flow so it causes no layout shift", () => {
    stubFetch(noContent);
    const { container } = render(
      <div data-testid="page">
        <GuardianOnboardingLayer state={{ ...base, guardianMessage: message }} onResolved={vi.fn()} />
      </div>,
    );
    const region = screen.getByRole("region", { name: "Setup tip from Matrix" });
    expect(container.contains(region)).toBe(false);
    expect(region.closest("[data-testid='shell-notification-stack']")).toBeTruthy();
  });

  it("anchors to the top-right stack on wide viewports", () => {
    stubViewport(false);
    render(<GuardianOnboardingLayer state={{ ...base, guardianMessage: message }} onResolved={vi.fn()} />);
    const region = screen.getByRole("region", { name: "Setup tip from Matrix" });
    expect(region.closest("[data-testid='shell-notification-stack']")).toBeTruthy();
    expect(screen.queryByTestId("guardian-bottom-slot")).toBeNull();
  });

  it("anchors to the bottom edge on narrow viewports so top controls stay reachable", () => {
    stubViewport(true);
    render(<GuardianOnboardingLayer state={{ ...base, guardianMessage: message }} onResolved={vi.fn()} />);
    const slot = screen.getByTestId("guardian-bottom-slot");
    expect(slot.className).toContain("bottom-[calc(env(safe-area-inset-bottom)+0.75rem)]");
    expect(slot.className).toContain("fixed");
    expect(slot.contains(screen.getByRole("region", { name: "Setup tip from Matrix" }))).toBe(true);
    expect(slot.contains(screen.getByText(NOTICE_COPY))).toBe(true);
    expect(screen.queryByTestId("shell-notification-stack")).toBeNull();
  });

  it("caps the bottom slot height and scrolls inside it, so a long tip cannot cover a short screen", () => {
    stubViewport(true);
    const long = { ...message, text: Array.from({ length: 40 }, (_, i) => `line ${i}`).join("\n") };
    render(<GuardianOnboardingLayer state={{ ...base, guardianMessage: long }} onResolved={vi.fn()} />);
    const slot = screen.getByTestId("guardian-bottom-slot");
    expect(slot.className).toContain("max-h-[min(40dvh,24rem)]");
    expect(slot.className).toContain("overflow-y-auto");
    expect(slot.className).toContain("overscroll-contain");
  });

  it("publishes the bottom slot height as --guardian-bottom-inset and clears it on unmount", () => {
    stubViewport(true);
    const observers: Array<{ callback: ResizeObserverCallback; target: Element | null; disconnected: boolean }> = [];
    class FakeResizeObserver {
      private readonly record: (typeof observers)[number];
      constructor(callback: ResizeObserverCallback) {
        this.record = { callback, target: null, disconnected: false };
        observers.push(this.record);
      }
      observe(target: Element) { this.record.target = target; }
      unobserve() {}
      disconnect() { this.record.disconnected = true; }
    }
    vi.stubGlobal("ResizeObserver", FakeResizeObserver);
    const root = document.documentElement;
    const { unmount } = render(
      <GuardianOnboardingLayer state={{ ...base, guardianMessage: message }} onResolved={vi.fn()} />,
    );
    const slot = screen.getByTestId("guardian-bottom-slot");
    const observer = observers.find((entry) => entry.target === slot);
    expect(observer).toBeTruthy();
    act(() => {
      observer?.callback(
        [{ target: slot, contentRect: { height: 180 } } as unknown as ResizeObserverEntry],
        {} as ResizeObserver,
      );
    });
    expect(root.style.getPropertyValue("--guardian-bottom-inset")).toBe(
      "calc(180px + 0.75rem + env(safe-area-inset-bottom))",
    );
    unmount();
    expect(observer?.disconnected).toBe(true);
    expect(root.style.getPropertyValue("--guardian-bottom-inset")).toBe("");
  });

  it("does not publish an inset on wide viewports", () => {
    stubViewport(false);
    render(<GuardianOnboardingLayer state={{ ...base, guardianMessage: message }} onResolved={vi.fn()} />);
    expect(document.documentElement.style.getPropertyValue("--guardian-bottom-inset")).toBe("");
  });

  it("renders no card without a guardian message", () => {
    render(<GuardianOnboardingLayer state={base} onResolved={vi.fn()} />);
    expect(screen.queryByRole("region", { name: "Setup tip from Matrix" })).toBeNull();
  });
});

describe("BootSequence guardian help", () => {
  beforeEach(resetNotice);
  afterEach(() => {
    cleanup();
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  it("shows the journey's tip and notice, and refreshes the journey after dismiss", async () => {
    let journey: JourneyState = {
      phase: "provisioning",
      detail: "Building your Matrix computer",
      nextAction: { kind: "wait" },
      guardianMessage: message,
    };
    const fetchMock = stubFetch((url) => {
      if (url === DISMISS_URL) {
        journey = { ...journey, guardianMessage: undefined };
        return noContent();
      }
      return new Response(JSON.stringify(journey), { status: 200, headers: { "content-type": "application/json" } });
    });
    render(<BootSequence><div data-testid="shell">SHELL</div></BootSequence>);
    const region = await screen.findByRole("region", { name: "Setup tip from Matrix" });
    expect(within(region).getByText(message.text)).toBeTruthy();
    expect(screen.getByText(NOTICE_COPY)).toBeTruthy();
    const journeyCallsBefore = fetchMock.mock.calls.filter(([input]) => String(input).startsWith("/api/journey?") || String(input) === "/api/journey").length;
    fireEvent.click(within(region).getByRole("button", { name: "Got it" }));
    await waitFor(() => {
      expect(screen.queryByRole("region", { name: "Setup tip from Matrix" })).toBeNull();
    });
    await waitFor(() => {
      const journeyCalls = fetchMock.mock.calls.filter(([input]) => String(input) === "/api/journey").length;
      expect(journeyCalls).toBeGreaterThan(journeyCallsBefore);
    });
  });

  it("drops a card whose dismiss 404s once the refreshed journey omits it, before the next slow poll", async () => {
    let journey: JourneyState = {
      phase: "provisioning_failed",
      detail: "Setup needs attention",
      nextAction: { kind: "contact_support" },
      failure: { retryable: false, attempt: 1 },
      guardianMessage: message,
    };
    stubFetch((url) => {
      if (url === DISMISS_URL) {
        // Already dismissed elsewhere: the server no longer has it.
        journey = { ...journey, guardianMessage: undefined };
        return new Response(JSON.stringify({ error: "Not found" }), { status: 404 });
      }
      return new Response(JSON.stringify(journey), { status: 200, headers: { "content-type": "application/json" } });
    });
    render(<BootSequence><div data-testid="shell">SHELL</div></BootSequence>);
    const region = await screen.findByRole("region", { name: "Setup tip from Matrix" });
    fireEvent.click(within(region).getByRole("button", { name: "Got it" }));
    await waitFor(() => {
      expect(screen.queryByRole("region", { name: "Setup tip from Matrix" })).toBeNull();
    });
  });

  it("keeps a card whose dismiss fails while the refreshed journey still carries it", async () => {
    const journey: JourneyState = {
      phase: "provisioning_failed",
      detail: "Setup needs attention",
      nextAction: { kind: "contact_support" },
      failure: { retryable: false, attempt: 1 },
      guardianMessage: message,
    };
    const fetchMock = stubFetch((url) => (url === DISMISS_URL
      ? unavailable()
      : new Response(JSON.stringify(journey), { status: 200, headers: { "content-type": "application/json" } })));
    render(<BootSequence><div data-testid="shell">SHELL</div></BootSequence>);
    const region = await screen.findByRole("region", { name: "Setup tip from Matrix" });
    fireEvent.click(within(region).getByRole("button", { name: "Got it" }));
    await screen.findByRole("alert");
    await waitFor(() => {
      expect(fetchMock.mock.calls.filter(([input]) => String(input) === "/api/journey").length).toBe(2);
    });
    expect(screen.getByRole("region", { name: "Setup tip from Matrix" })).toBeTruthy();
  });

  it("shows a tip that arrives after the first journey response on a screen that does not otherwise poll", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true, toFake: ["setTimeout", "clearTimeout"] });
    try {
      let journey: JourneyState = {
        phase: "provisioning_failed",
        detail: "Setup needs attention",
        nextAction: { kind: "contact_support" },
        failure: { retryable: false, attempt: 1 },
      };
      stubFetch(() => new Response(JSON.stringify(journey), { status: 200, headers: { "content-type": "application/json" } }));
      render(<BootSequence><div data-testid="shell">SHELL</div></BootSequence>);
      await screen.findByRole("heading", { name: "Setup needs attention" });
      expect(screen.queryByRole("region", { name: "Setup tip from Matrix" })).toBeNull();
      journey = { ...journey, guardianMessage: message };
      await act(async () => {
        await vi.advanceTimersByTimeAsync(31_000);
      });
      const region = await screen.findByRole("region", { name: "Setup tip from Matrix" });
      expect(within(region).getByText(message.text)).toBeTruthy();
    } finally {
      vi.useRealTimers();
    }
  });

  it("keeps the last good screen when a background tip poll or refresh fails, so setup choices survive", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true, toFake: ["setTimeout", "clearTimeout"] });
    try {
      const journey: JourneyState = {
        phase: "install_choices_required",
        detail: "Choose default installs",
        nextAction: { kind: "choose_default_installs" },
      };
      let down = false;
      const fetchMock = stubFetch(() => (down
        ? unavailable()
        : new Response(JSON.stringify(journey), { status: 200, headers: { "content-type": "application/json" } })));
      const { result } = renderHook(() => useJourney());
      await waitFor(() => expect(result.current.status).toBe("ready"));
      down = true;
      await act(async () => {
        await vi.advanceTimersByTimeAsync(31_000);
      });
      act(() => result.current.refreshJourney());
      await waitFor(() => expect(fetchMock.mock.calls.length).toBeGreaterThanOrEqual(3));
      expect(result.current).toMatchObject({ status: "ready", state: journey });
      // Failed background polls retry at the slow interval rather than every few seconds.
      const callsWhileDown = fetchMock.mock.calls.length;
      await act(async () => {
        await vi.advanceTimersByTimeAsync(10_000);
      });
      expect(fetchMock.mock.calls.length).toBe(callsWhileDown);
    } finally {
      vi.useRealTimers();
    }
  });

  it("retries failed polls every few seconds once a build starts from a tip-waiting screen, keeping the screen", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true, toFake: ["setTimeout", "clearTimeout"] });
    try {
      const journey: JourneyState = {
        phase: "install_choices_required",
        detail: "Choose default installs",
        nextAction: { kind: "choose_default_installs" },
      };
      let down = false;
      const fetchMock = stubFetch(() => (down
        ? unavailable()
        : new Response(JSON.stringify(journey), { status: 200, headers: { "content-type": "application/json" } })));
      const { result, rerender } = renderHook(({ keepPolling }) => useJourney({ keepPolling }), { initialProps: { keepPolling: false } });
      await waitFor(() => expect(result.current.status).toBe("ready"));
      down = true;
      rerender({ keepPolling: true }); // the owner pressed Build
      await waitFor(() => expect(fetchMock.mock.calls.length).toBe(2));
      await act(async () => {
        await vi.advanceTimersByTimeAsync(9_000);
      });
      expect(fetchMock.mock.calls.length).toBeGreaterThanOrEqual(4);
      expect(result.current).toMatchObject({ status: "ready", state: journey });
    } finally {
      vi.useRealTimers();
    }
  });

  it("pads the onboarding screen by the guardian inset so its actions scroll above the card", async () => {
    stubFetch(() => new Response(JSON.stringify({
      phase: "provisioning_failed",
      detail: "Setup needs attention",
      nextAction: { kind: "retry_provision" },
      failure: { retryable: true, attempt: 1 },
    }), { status: 200, headers: { "content-type": "application/json" } }));
    const { container } = render(<BootSequence><div data-testid="shell">SHELL</div></BootSequence>);
    await screen.findByRole("button", { name: /Retry setup/ });
    const main = container.querySelector("[data-matrix-boot-sequence='true']") as HTMLElement;
    expect(main.getAttribute("style")).toContain("var(--guardian-bottom-inset, 0px)");
  });
});
