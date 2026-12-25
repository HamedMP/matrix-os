// @vitest-environment jsdom

import { act, cleanup, renderHook } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { useShellOnboardingIntegrations } from "@/components/onboarding-widget/use-shell-onboarding-integrations";
import { useOnboardingAppConnect } from "@desktop/renderer/src/features/onboarding-widget/use-onboarding-app-connect";
import { useIntegrations } from "@desktop/renderer/src/features/integrations/integrations-store";
import type { ApiClient } from "@desktop/renderer/src/lib/api";
import { invoke } from "@desktop/renderer/src/lib/operator";
import { useConnection } from "@desktop/renderer/src/stores/connection";

const browser = "https://preview-ui.example.test";
const gateway = "https://preview-api.example.test";
const inventory = "/api/integrations";
vi.mock("@desktop/renderer/src/lib/operator", () => ({
  invoke: vi.fn(async (channel: string) => channel === "app:get-preview" ? { browserOrigin: browser } : { ok: true }),
}));

beforeEach(() => {
  vi.useFakeTimers();
  vi.stubEnv("NEXT_PUBLIC_MATRIX_APP_URL", browser);
  vi.stubEnv("VITE_MATRIX_APP_ORIGIN", "https://app.matrix-os.com");
  useConnection.setState({ platformHost: gateway });
});
afterEach(() => {
  cleanup();
  vi.unstubAllEnvs();
  vi.useRealTimers();
  vi.restoreAllMocks();
  vi.clearAllMocks();
  useIntegrations.setState(useIntegrations.getInitialState(), true);
  useConnection.setState(useConnection.getInitialState(), true);
});

function renderConnect(surface: "shell" | "desktop", service: string, url: string) {
  const dispatch = vi.fn();
  const calls: string[] = [];
  const popup = { opener: {}, location: { href: "about:blank" }, closed: false, close: vi.fn() };
  vi.spyOn(window, "open").mockReturnValue(popup as unknown as Window);
  const row = { id: "selected", service, status: "active" };
  let started = false;
  const request = (path: string, method: string) => {
    if (started) calls.push(`${method} ${path}`);
    if (path === `${inventory}/gmail/connection-options`) return { methods: ["matrix"], defaultMethod: "matrix" };
    if (path === `${inventory}/available`) return [{ id: service, name: service, category: "work" }];
    if (path === `${inventory}/connect`) {
      started = true;
      return { url, service };
    }
    if (path === inventory) return started ? [row] : [];
    if (path === `${inventory}/sync`) return { services: [row] };
    throw new Error("Unexpected onboarding endpoint");
  };
  const fetchFn: typeof fetch = async (input, init) => Response.json(request(new URL(String(input)).pathname, init?.method ?? "GET"));
  const api = {
    get: async (path: string) => request(path, "GET"),
    post: async (path: string) => request(path, "POST"),
  } as unknown as ApiClient;
  const hook = surface === "shell"
    ? renderHook(() => useShellOnboardingIntegrations(dispatch, { gatewayUrl: gateway, fetchFn }))
    : renderHook(() => useOnboardingAppConnect(api, dispatch));
  return { calls, dispatch, popup, connect: async () => {
    await act(async () => { await vi.advanceTimersByTimeAsync(0); });
    act(() => hook.result.current.connectApp(service));
    const current = hook.result.current;
    if (service === "gmail" && "gmailChoice" in current) act(() => current.gmailChoice.choose("matrix"));
    await act(async () => { await vi.advanceTimersByTimeAsync(2_000); });
  } };
}

describe.each(["shell", "desktop"] as const)("%s onboarding consent routing", surface => {
  it.each([
    ["gmail", "gmail"],
    ["google_drive", "google-workspace"],
    ["linear", "linear"],
    ["slack", "slack"],
    ["github", "github"],
    ["discord", "discord"],
  ])("confirms %s through owner inventory without starting legacy sync", async (service, family) => {
    const path = service === "gmail" ? "/auth/gmail" : `${inventory}/${family}/oauth/authorize`;
    const url = `${browser}${path}?state=${"a".repeat(43)}`;
    const flow = renderConnect(surface, service, url);
    await flow.connect();
    if (surface === "shell") expect(flow.popup.location.href).toBe(url);
    else expect(invoke).toHaveBeenCalledWith("shell:open-external", { url });
    expect(flow.calls).toEqual([`GET ${inventory}`]);
    expect(flow.dispatch).toHaveBeenCalledWith({ type: "connect.succeeded", service });
  });

  it("refuses a Matrix launcher on the API origin before opening it or requesting sync", async () => {
    const url = `${gateway}${inventory}/slack/oauth/authorize?state=${"b".repeat(43)}`;
    const flow = renderConnect(surface, "slack", url);
    await flow.connect();
    expect(flow.popup.location.href).toBe("about:blank");
    expect(invoke).not.toHaveBeenCalledWith("shell:open-external", { url });
    expect(flow.calls).toEqual([]);
    expect(flow.dispatch).toHaveBeenCalledWith({ type: "connect.failed", service: "slack" });
  });

  it("rejects a Gmail launcher outside the configured browser origin", async () => {
    const url = `${gateway}/auth/gmail?state=${"b".repeat(43)}`;
    const flow = renderConnect(surface, "gmail", url);
    await flow.connect();
    expect(flow.popup.location.href).toBe("about:blank");
    expect(invoke).not.toHaveBeenCalledWith("shell:open-external", { url });
    expect(flow.calls).toEqual([]);
    expect(flow.dispatch).toHaveBeenCalledWith({ type: "connect.failed", service: "gmail" });
  });

  it("still reconciles a legacy Slack consent through sync", async () => {
    const flow = renderConnect(surface, "slack", "https://pipedream.com/connect?token=fixture");
    await flow.connect();
    expect(flow.calls).toEqual([`POST ${inventory}/sync`]);
    expect(flow.dispatch).toHaveBeenCalledWith({ type: "connect.succeeded", service: "slack" });
  });
});
