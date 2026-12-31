// @vitest-environment jsdom
import React from "react";
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { GuardianTipsSetting } from "../../shell/src/components/settings/sections/GuardianTipsSetting";

// Web Desktop, Web Canvas and Web Mobile Settings -> System -> Notifications -> Setup tips.

function json(body: unknown, status = 200) {
  return new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
}

function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((next) => { resolve = next; });
  return { promise, resolve };
}

type Route = (init: RequestInit | undefined) => Promise<Response> | Response;

function stubGateway(routes: { state?: Route; mute?: Route }) {
  const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    if (url.endsWith("/api/guardian/state")) return routes.state ? routes.state(init) : json({ muted: false, messagesToday: 0 });
    if (url.endsWith("/api/guardian/mute")) return routes.mute ? routes.mute(init) : json({ muted: JSON.parse(String(init?.body)).muted });
    throw new Error(`unexpected fetch ${url}`);
  });
  vi.stubGlobal("fetch", fetchMock);
  return fetchMock;
}

const toggle = () => screen.getByRole("switch", { name: "Setup tips" });
const muteCalls = (fetchMock: ReturnType<typeof stubGateway>) =>
  fetchMock.mock.calls.filter(([url]) => String(url).endsWith("/api/guardian/mute"));

describe("Guardian setup tips setting", () => {
  beforeEach(() => {
    vi.spyOn(console, "warn").mockImplementation(() => undefined);
  });
  afterEach(() => {
    cleanup();
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  it("reflects the computer's state: on when not muted, off when muted", async () => {
    stubGateway({ state: () => json({ muted: false, messagesToday: 1 }) });
    render(<GuardianTipsSetting />);
    expect(await screen.findByText("Matrix may send tips when setup gets stuck.")).toBeTruthy();
    await waitFor(() => expect(toggle().getAttribute("aria-checked")).toBe("true"));
    expect(toggle().hasAttribute("disabled")).toBe(false);
    // The shared @matrix-os/ui switch that Electron Desktop renders too, on the shell's focus ring.
    expect(toggle().getAttribute("data-slot")).toBe("setup-tips-switch");
    expect(toggle().tagName).toBe("BUTTON");
    expect(toggle().className).toContain("focus-visible:ring-ring");
    cleanup();

    stubGateway({ state: () => json({ muted: true, messagesToday: 0 }) });
    render(<GuardianTipsSetting />);
    await waitFor(() => expect(toggle().hasAttribute("disabled")).toBe(false));
    expect(toggle().getAttribute("aria-checked")).toBe("false");
  });

  it("loads with cookies, no cache and a bounded signal, and stays disabled while loading", async () => {
    const pending = deferred<Response>();
    const fetchMock = stubGateway({ state: () => pending.promise });
    render(<GuardianTipsSetting />);
    expect(toggle().hasAttribute("disabled")).toBe(true);
    const [url, init] = fetchMock.mock.calls[0] as unknown as [string, RequestInit];
    expect(url).toBe(`${window.location.origin}/api/guardian/state`);
    expect(init).toMatchObject({ method: "GET", credentials: "include", cache: "no-store" });
    expect(init.signal).toBeInstanceOf(AbortSignal);
    await act(async () => pending.resolve(json({ muted: false, messagesToday: 0 })));
    expect(toggle().hasAttribute("disabled")).toBe(false);
  });

  it("turning tips off posts muted=true, flips at once and stays disabled until the server answers", async () => {
    const answer = deferred<Response>();
    const fetchMock = stubGateway({ mute: () => answer.promise });
    render(<GuardianTipsSetting />);
    await waitFor(() => expect(toggle().hasAttribute("disabled")).toBe(false));
    fireEvent.click(toggle());
    expect(toggle().getAttribute("aria-checked")).toBe("false");
    expect(toggle().hasAttribute("disabled")).toBe(true);
    const [, init] = muteCalls(fetchMock)[0] as unknown as [string, RequestInit];
    expect(init).toMatchObject({ method: "POST", credentials: "include" });
    expect(JSON.parse(String(init.body))).toEqual({ muted: true });
    await act(async () => answer.resolve(json({ muted: true })));
    expect(toggle().getAttribute("aria-checked")).toBe("false");
    expect(toggle().hasAttribute("disabled")).toBe(false);
    expect(screen.queryByRole("alert")).toBeNull();
  });

  it("turning tips back on posts muted=false", async () => {
    const fetchMock = stubGateway({ state: () => json({ muted: true, messagesToday: 0 }) });
    render(<GuardianTipsSetting />);
    await waitFor(() => expect(toggle().hasAttribute("disabled")).toBe(false));
    fireEvent.click(toggle());
    await waitFor(() => expect(toggle().hasAttribute("disabled")).toBe(false));
    expect(JSON.parse(String((muteCalls(fetchMock)[0]![1] as RequestInit).body))).toEqual({ muted: false });
    expect(toggle().getAttribute("aria-checked")).toBe("true");
  });

  it("reverts the switch and shows a generic error when the change fails, never the server's text", async () => {
    stubGateway({ mute: () => json({ error: "pg: connection refused at /var/lib/postgres" }, 503) });
    render(<GuardianTipsSetting />);
    await waitFor(() => expect(toggle().hasAttribute("disabled")).toBe(false));
    fireEvent.click(toggle());
    const alert = await screen.findByRole("alert");
    expect(alert.textContent).toBe("Couldn't update setup tips. Try again.");
    expect(toggle().getAttribute("aria-checked")).toBe("true");
    expect(toggle().hasAttribute("disabled")).toBe(false);
    expect(document.body.textContent).not.toMatch(/postgres|refused/);
  });

  it("reports a mute the account did not save as a failure, not a success (gateway 502)", async () => {
    // Yuhan review (#4020): tips could resume on another computer after a "saved" mute.
    stubGateway({ mute: () => json({ error: "Not saved" }, 502) });
    render(<GuardianTipsSetting />);
    await waitFor(() => expect(toggle().hasAttribute("disabled")).toBe(false));
    fireEvent.click(toggle());
    expect((await screen.findByRole("alert")).textContent).toBe("Couldn't update setup tips. Try again.");
    expect(toggle().getAttribute("aria-checked")).toBe("true");
    expect(toggle().hasAttribute("disabled")).toBe(false);
  });

  it("reverts when the request itself fails (offline or timed out)", async () => {
    stubGateway({ mute: () => Promise.reject(new TypeError("Failed to fetch")) });
    render(<GuardianTipsSetting />);
    await waitFor(() => expect(toggle().hasAttribute("disabled")).toBe(false));
    fireEvent.click(toggle());
    expect((await screen.findByRole("alert")).textContent).toBe("Couldn't update setup tips. Try again.");
    expect(toggle().getAttribute("aria-checked")).toBe("true");
  });

  it.each([404, 503])("hides the setting without an error when the computer has no Guardian (%i)", async (status) => {
    stubGateway({ state: () => json({ error: "Service unavailable" }, status) });
    const { container } = render(<GuardianTipsSetting />);
    await waitFor(() => expect(container.textContent).toBe(""));
    expect(screen.queryByRole("alert")).toBeNull();
  });

  it("keeps the switch disabled with a generic message when the state cannot load for another reason", async () => {
    stubGateway({ state: () => json({ error: "boom" }, 500) });
    render(<GuardianTipsSetting />);
    expect((await screen.findByRole("alert")).textContent).toBe("Setup tips settings are unavailable right now.");
    expect(toggle().hasAttribute("disabled")).toBe(true);
  });

  it("treats a malformed state body as a load failure", async () => {
    stubGateway({ state: () => json({ muted: "no" }) });
    render(<GuardianTipsSetting />);
    expect((await screen.findByRole("alert")).textContent).toBe("Setup tips settings are unavailable right now.");
    expect(toggle().hasAttribute("disabled")).toBe(true);
  });
});

describe("Settings -> System wiring", () => {
  afterEach(() => {
    cleanup();
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  it("shows the Setup tips switch in the System section", async () => {
    vi.spyOn(console, "warn").mockImplementation(() => undefined);
    vi.stubGlobal("fetch", vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url.endsWith("/api/guardian/state")) return json({ muted: false, messagesToday: 0 });
      if (url.endsWith("/health")) return json({ status: "ok", cronJobs: 0, channels: {} });
      return json({ error: "Not found" }, 404);
    }));
    const { SystemSection } = await import("../../shell/src/components/settings/sections/SystemSection");
    render(<SystemSection />);
    await waitFor(() => expect(toggle().getAttribute("aria-checked")).toBe("true"));
  });
});
