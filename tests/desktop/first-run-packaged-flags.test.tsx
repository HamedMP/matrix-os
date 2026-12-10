// @vitest-environment jsdom
// Outcome: packaged signed-out startup uses an anonymous rollout read, never an account's Support flags.
// Faults: unreachable Welcome with rollout on, production env bypass, fail-open response/timeout,
// or an earlier auth generation's response reopening Welcome after the connection changed.
import React from "react";
import "@testing-library/jest-dom/vitest";
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("@desktop/renderer/src/lib/operator", () => ({
  invoke: vi.fn(async (channel: string) => {
    if (channel === "state:get") return { value: null };
    if (channel === "auth:start-device-flow") return { userCode: "KEEP-CODE", verificationUri: "https://auth.invalid/approve", expiresIn: 600 };
    if (channel === "auth:poll") return { status: "pending" };
    return { version: "test" };
  }),
  onEvent: vi.fn(() => () => {}),
}));
vi.mock("@desktop/renderer/src/features/signin/SignIn", async importOriginal => {
  const { default: Original } = await importOriginal<typeof import("@desktop/renderer/src/features/signin/SignIn")>();
  return { default: () => <><span>classic sign-in</span><Original /></> };
});
vi.mock("@desktop/renderer/src/features/first-run/SignedOutStudio", () => ({ SignedOutStudio: () => <div>local Studio</div> }));

const keys = ["studio_v2", "studio_v2_shell", "studio_v2_first_run"];
const flags = (disabled?: string) => ({ flags: Object.fromEntries(keys.map(key => [key, { enabled: key !== disabled }])) });
let http: ReturnType<typeof vi.fn>;

beforeEach(() => {
  vi.resetModules();
  vi.useFakeTimers();
  vi.stubEnv("DEV", false);
  vi.stubEnv("PROD", true);
  vi.stubEnv("VITE_POSTHOG_PROJECT_TOKEN", "phc_public_fixture");
  // Deliberately populated: a packaged renderer must never use forced-on development values.
  vi.stubEnv("VITE_MATRIX_FLAGS", "all");
  http = vi.fn(async () => Response.json(flags()));
  vi.stubGlobal("fetch", http);
  vi.stubGlobal("ResizeObserver", class { observe() {} unobserve() {} disconnect() {} });
  HTMLDialogElement.prototype.showModal = function () { this.open = true; };
  HTMLDialogElement.prototype.close = function () { this.open = false; };
});
afterEach(() => { cleanup(); vi.useRealTimers(); vi.unstubAllEnvs(); vi.unstubAllGlobals(); });

async function mount() {
  const { useConnection } = await import("@desktop/renderer/src/stores/connection");
  useConnection.setState({ status: "signed-out", platformHost: "https://matrix-app.invalid", api: null,
    userId: null, handle: null, authGeneration: 1 });
  const { default: Gate } = await import("@desktop/renderer/src/features/first-run/FirstRunGate");
  render(<Gate />);
  await act(async () => { if (vi.isFakeTimers()) await vi.advanceTimersByTimeAsync(0); else await Promise.resolve(); });
  return useConnection;
}
const welcome = () => screen.queryByRole("heading", { name: "Welcome to Matrix" });

describe("packaged FirstRunGate anonymous rollout", () => {
  // This first case cold-imports the real signed-out UI graph. Its setup exceeded Vitest's 20s
  // default once; keep transport/UI deadlines asserted separately below, without timing transforms.
  it("reaches Welcome with all three server flags on, without mounting authenticated Support", async () => {
    await mount();
    expect(welcome()).toBeInTheDocument();
    expect(http).toHaveBeenCalledTimes(1);
    const [url, init] = http.mock.calls[0] as [string, RequestInit];
    expect(url).toBe("https://matrix-app.invalid/relay/flags/?v=2&matrix_first_run=1");
    expect(init).toMatchObject({ method: "POST", credentials: "omit", cache: "no-store", redirect: "error" });
    expect(new Headers(init.headers).get("authorization")).toBeNull();
    const body = JSON.parse(String(init.body));
    expect(Object.keys(body).sort()).toEqual(["distinct_id", "flag_keys", "token"]);
    expect(body).toMatchObject({ token: "phc_public_fixture", flag_keys: keys, distinct_id: expect.any(String) });
  }, 45_000);

  it.each(keys)("server %s off stays in classic sign-in despite Vite all", async disabled => {
    http.mockResolvedValue(Response.json(flags(disabled)));
    await mount();
    await act(async () => { await vi.advanceTimersByTimeAsync(4_001); });
    expect(welcome()).toBeNull();
    expect(screen.getByText("classic sign-in")).toBeInTheDocument();
  });

  it("accepts the older boolean flags response supported by the existing relay fixture", async () => {
    http.mockResolvedValue(Response.json({ featureFlags: Object.fromEntries(keys.map(key => [key, true])) }));
    await mount();
    expect(welcome()).toBeInTheDocument();
  });

  it.each([{}, { flags: { ...flags().flags, studio_v2: { enabled: "true" } } }, { errorsWhileComputingFlags: true, ...flags() }])(
    "an unavailable or invalid response fails closed: %j", async response => {
      http.mockResolvedValue(Response.json(response));
      await mount();
      await act(async () => { await vi.advanceTimersByTimeAsync(4_001); });
      expect(welcome()).toBeNull();
      expect(screen.getByText("classic sign-in")).toBeInTheDocument();
    },
  );

  it("a missing project token cannot be replaced by forced-on production flags", async () => {
    vi.stubEnv("VITE_POSTHOG_PROJECT_TOKEN", "");
    await mount();
    expect(welcome()).toBeNull();
    expect(screen.getByText("classic sign-in")).toBeInTheDocument();
    expect(http).not.toHaveBeenCalled();
  });

  it("a production forced-off override still wins over an enabled remote rollout", async () => {
    vi.stubEnv("VITE_MATRIX_FLAGS", "all,-studio_v2_first_run");
    await mount();
    expect(welcome()).toBeNull();
    expect(screen.getByText("classic sign-in")).toBeInTheDocument();
  });

  it("a network failure falls back to classic sign-in", async () => {
    http.mockRejectedValue(new TypeError("offline fixture"));
    await mount();
    await act(async () => { await vi.advanceTimersByTimeAsync(4_001); });
    expect(welcome()).toBeNull();
    expect(screen.getByText("classic sign-in")).toBeInTheDocument();
  });

  it("the four-second unresolved gate fails closed", async () => {
    http.mockImplementation(() => new Promise(() => {}));
    await mount();
    await act(async () => { await vi.advanceTimersByTimeAsync(4_001); });
    expect(welcome()).toBeNull();
    expect(screen.getByText("classic sign-in")).toBeInTheDocument();
  });

  it("an old connection response cannot reopen Welcome in the next auth generation", async () => {
    let finish!: (response: Response) => void;
    http.mockImplementationOnce(() => new Promise<Response>(resolve => { finish = resolve; }));
    const connection = await mount();
    expect(http).toHaveBeenCalledTimes(1);
    http.mockResolvedValue(Response.json(flags("studio_v2_first_run")));
    await act(async () => { connection.setState({ platformHost: "https://next-app.invalid", authGeneration: 2 });
      await vi.advanceTimersByTimeAsync(0); });
    await act(async () => { finish(Response.json(flags())); await vi.advanceTimersByTimeAsync(0); });
    expect(welcome()).toBeNull();
    expect(screen.getByText("classic sign-in")).toBeInTheDocument();
    expect(http).toHaveBeenCalledTimes(2);
    const [oldUrl, oldInit] = http.mock.calls[0] as [string, RequestInit];
    const [nextUrl, nextInit] = http.mock.calls[1] as [string, RequestInit];
    expect(oldUrl).not.toBe(nextUrl);
    expect(oldInit.signal?.aborted).toBe(true);
    expect(JSON.parse(String(oldInit.body)).distinct_id).not.toBe(JSON.parse(String(nextInit.body)).distinct_id);
  });

  it("an enabled earlier generation cannot keep Welcome open while its replacement is unresolved", async () => {
    const connection = await mount();
    expect(welcome()).toBeInTheDocument();
    http.mockImplementation(() => new Promise(() => {}));
    await act(async () => { connection.setState({ authGeneration: 2 }); await vi.advanceTimersByTimeAsync(0); });
    expect(welcome()).toBeNull();
    await act(async () => { await vi.advanceTimersByTimeAsync(4_001); });
    expect(screen.getByText("classic sign-in")).toBeInTheDocument();
  });

  it("a mounted Welcome follows a remote kill without persisting an enabled flag", async () => {
    await mount();
    expect(welcome()).toBeInTheDocument();
    http.mockResolvedValue(Response.json(flags("studio_v2_first_run")));
    await act(async () => { await vi.advanceTimersByTimeAsync(30_001); });
    expect(welcome()).toBeNull();
    expect(screen.getByText("classic sign-in")).toBeInTheDocument();
    expect(http).toHaveBeenCalledTimes(2);
    expect(JSON.parse(String(http.mock.calls[0]![1].body)).distinct_id)
      .toBe(JSON.parse(String(http.mock.calls[1]![1].body)).distinct_id);
  });

  it("a rollout turning on cannot unmount classic sign-in during actual device approval", async () => {
    http.mockResolvedValue(Response.json(flags("studio_v2_first_run")));
    await mount();
    await act(async () => { fireEvent.click(screen.getByRole("button", { name: "Create account" })); });
    expect(screen.getByText("KEEP-CODE")).toBeInTheDocument();
    http.mockResolvedValue(Response.json(flags()));
    await act(async () => { await vi.advanceTimersByTimeAsync(30_001); });
    expect(screen.getByText("KEEP-CODE")).toBeInTheDocument();
    expect(welcome()).toBeNull();
    expect(document.documentElement).not.toHaveAttribute("data-studio-v2");
    const { invoke } = await import("@desktop/renderer/src/lib/operator");
    const before = vi.mocked(invoke).mock.calls.filter(([channel]) => channel === "auth:poll").length;
    await act(async () => { await vi.advanceTimersByTimeAsync(2_001); });
    expect(vi.mocked(invoke).mock.calls.filter(([channel]) => channel === "auth:poll").length).toBeGreaterThan(before);
  });

  it("a remote kill lets an open first-run approval finish, then applies after cancellation", async () => {
    await mount();
    fireEvent.click(screen.getByRole("button", { name: /Get a Matrix computer/ }));
    await act(async () => { fireEvent.click(screen.getByRole("button", { name: "Create account" })); });
    expect(screen.getByText("KEEP-CODE")).toBeInTheDocument();
    http.mockResolvedValue(Response.json(flags("studio_v2_first_run")));
    await act(async () => { await vi.advanceTimersByTimeAsync(30_001); });
    expect(screen.getByText("KEEP-CODE")).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
    expect(screen.getByText("classic sign-in")).toBeInTheDocument();
    expect(welcome()).toBeNull();
  });

  it("cancels a rejected response body instead of leaving its stream open", async () => {
    const cancel = vi.fn();
    http.mockResolvedValue(new Response(new ReadableStream({ cancel }), { status: 503 }));
    await mount();
    expect(cancel).toHaveBeenCalledTimes(1);
    expect(screen.getByText("classic sign-in")).toBeInTheDocument();
  });

  it("cancels a late stale response before reading its body", async () => {
    let finish!: (response: Response) => void;
    http.mockImplementationOnce(() => new Promise<Response>(resolve => { finish = resolve; }));
    const connection = await mount();
    http.mockResolvedValue(Response.json(flags("studio_v2_first_run")));
    await act(async () => { connection.setState({ authGeneration: 2 }); await vi.advanceTimersByTimeAsync(0); });
    const cancel = vi.fn();
    await act(async () => { finish(new Response(new ReadableStream({ cancel }))); await vi.advanceTimersByTimeAsync(0); });
    expect(cancel).toHaveBeenCalledTimes(1);
    expect(screen.getByText("classic sign-in")).toBeInTheDocument();
  });

  it("enforces the real transport deadline before the four-second UI fallback", async () => {
    vi.useRealTimers();
    let aborted = false;
    http.mockImplementation((_url, init: RequestInit) => new Promise((_resolve, reject) => {
      init.signal!.addEventListener("abort", () => { aborted = true; reject(new DOMException("fixture timeout", "AbortError")); }, { once: true });
    }));
    await mount();
    await act(async () => { await new Promise(resolve => setTimeout(resolve, 3_200)); });
    expect(aborted).toBe(true);
    expect(screen.getByText("classic sign-in")).toBeInTheDocument();
  }, 10_000);

  it("the transport deadline cancels a successful response with a stalled body", async () => {
    vi.useRealTimers();
    const cancel = vi.fn();
    http.mockResolvedValue(new Response(new ReadableStream({
      start(controller) { controller.enqueue(new TextEncoder().encode("{")); }, cancel,
    })));
    await mount();
    await act(async () => { await new Promise(resolve => setTimeout(resolve, 3_200)); });
    expect(cancel).toHaveBeenCalledTimes(1);
    expect(screen.getByText("classic sign-in")).toBeInTheDocument();
  }, 10_000);
});

describe("first-run anonymous network boundary", () => {
  async function send(path: string, method = "POST", initial: Record<string, string> = {}) {
    const { installHeaderInjection } = await import("@desktop/main/auth/header-injection");
    type Session = Parameters<typeof installHeaderInjection>[0];
    let listener!: Parameters<Session["webRequest"]["onBeforeSendHeaders"]>[0];
    const token = vi.fn(() => "just-approved-owner");
    installHeaderInjection({ webRequest: { onBeforeSendHeaders: next => { listener = next; }, onHeadersReceived: () => {} } },
      token, () => "https://matrix-app.invalid", "null");
    let headers: Record<string, string> = {};
    listener({ url: new URL(path, "https://matrix-app.invalid").href, method,
      requestHeaders: initial }, result => { headers = result.requestHeaders; });
    return { headers: new Headers(headers), token };
  }
  it.each(["POST", "OPTIONS"])("keeps the marked anonymous %s credential-free even after approval", async method => {
    const { headers, token } = await send("/relay/flags/?v=2&matrix_first_run=1", method,
      { authorization: "Bearer earlier-owner", Cookie: "session=fixture" });
    expect(headers.get("authorization")).toBeNull();
    expect(headers.get("cookie")).toBeNull();
    expect(token).not.toHaveBeenCalled();
  });
  it.each(["/relay/flags/?v=2", "/relay/api/conversations/v1/widget/message", "/api/chat?matrix_first_run=1"])(
    "preserves existing signed-in authorization for %s", async path => {
      expect((await send(path)).headers.get("authorization")).toBe("Bearer just-approved-owner");
    },
  );
  it.each(["?matrix_first_run=1", "?v=1&matrix_first_run=1", "?v=2&v=1&matrix_first_run=1",
    "?v=2&matrix_first_run=1&matrix_first_run=1"])("keeps credentials outside the exact public query: %s", async query => {
    expect((await send(`/relay/flags/${query}`)).headers.get("authorization")).toBe("Bearer just-approved-owner");
  });
  it("keeps GET authorization and never strips headers on a different origin", async () => {
    expect((await send("/relay/flags/?v=2&matrix_first_run=1", "GET")).headers.get("authorization"))
      .toBe("Bearer just-approved-owner");
    const { headers } = await send("https://other.invalid/relay/flags/?v=2&matrix_first_run=1", "POST",
      { authorization: "Bearer other-origin", cookie: "other=fixture" });
    expect(headers.get("authorization")).toBe("Bearer other-origin");
    expect(headers.get("cookie")).toBe("other=fixture");
  });
});
