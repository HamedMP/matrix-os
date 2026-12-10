// @vitest-environment jsdom
import React from "react";
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { desktopRequestSessionKey, DESKTOP_REQUEST_SESSION_HEADER } from "../../desktop/src/shared/request-session";
import { createApiClient } from "../../desktop/src/renderer/src/lib/api";
import { createDesktopAccountPoolClient } from "../../desktop/src/renderer/src/features/settings/account-pool-client";
import { DesktopAccountPool } from "../../desktop/src/renderer/src/features/settings/DesktopAccountPool";
import { useConnection } from "../../desktop/src/renderer/src/stores/connection";

afterEach(() => {
  cleanup();
  useConnection.setState(useConnection.getInitialState(), true);
});

it("sends account reads and policy changes to the runtime and credential generation displayed in Settings", async () => {
  const pool = { harness: "claude", revision: 1, members: [], onLimit: "ask", autoContinue: false };
  const send = vi.fn(async (url: string, init?: RequestInit) => Response.json(
    url.includes("/candidates") ? { candidates: [] }
      : init?.method === "PUT" ? { ...pool, onLimit: "switch", revision: 2 } : pool,
  ));
  const scope = { authGeneration: 7, runtimeSlot: "preview" };
  const api = createApiClient({ baseUrl: "https://computer.example", getRuntimeSlot: () => "primary", fetchFn: send });
  useConnection.setState({ ...scope, api, status: "signed-in" });
  render(<DesktopAccountPool />);
  fireEvent.click(await screen.findByRole("switch", { name: "Auto-switch for new runs" }));
  await waitFor(() => expect(send.mock.calls.some(([, init]) => init?.method === "PUT")).toBe(true));
  for (const [url, init] of send.mock.calls) {
    expect(new URL(url).searchParams.get("runtime")).toBe(scope.runtimeSlot);
    expect(new Headers(init?.headers).get(DESKTOP_REQUEST_SESSION_HEADER)).toBe(desktopRequestSessionKey(scope));
  }
  // WS-15 5.5 (requests/ws15-mid-task-account-switch.md): policy reads and writes negotiate the mid-task consent
  // next to the member limits, so Electron sees the same choice as Web.
  for (const [url, init] of send.mock.calls.filter(([url]) => !url.includes("/candidates"))) {
    expect(new Headers(init?.headers).get("prefer")?.split(",").map((value) => value.trim()), url)
      .toEqual(["include-member-limits", "include-mid-task-switch"]);
  }
});

// t14m/t1jb 5.5 (WS-5 4a589325ac): the switching choices are live on Electron as on Web, per harness (Claude's
// same-model switch is Not available yet). Fault: one host left on Coming soon.
it("offers the live switching choices on Electron", async () => {
  const pool = { harness: "claude", revision: 1, members: [], onLimit: "ask", autoContinue: false, midTaskAutoSwitch: false };
  const send = vi.fn(async (url: string) => Response.json(url.includes("/candidates") ? { candidates: [] } : pool));
  const scope = { authGeneration: 7, runtimeSlot: "primary" };
  const api = createApiClient({ baseUrl: "https://computer.example", getRuntimeSlot: () => "primary", fetchFn: send });
  useConnection.setState({ ...scope, api, status: "signed-in" });
  render(<DesktopAccountPool />);
  const group = await screen.findByRole("radiogroup", { name: "When a limit is hit mid-task" });
  expect(within(group).getByRole("radio", { name: "Switch agent with a handoff" }).hasAttribute("disabled")).toBe(false);
  expect(within(group).getByRole("radio", { name: "Switch account, same model" }).hasAttribute("disabled")).toBe(true);
  expect(group.textContent).toContain("Not available yet");
});

it("resets the observed limit on the displayed Electron session", async () => {
  const memberId = "11111111-1111-4111-8111-111111111111";
  const observationId = "22222222-2222-4222-8222-222222222222";
  const receipt = { memberId, observationId, resetAt: new Date().toISOString() };
  const scope = { authGeneration: 7, runtimeSlot: "preview" };
  const send = vi.fn(async (_url: string, _init?: RequestInit) => Response.json(receipt));
  const api = createApiClient({ baseUrl: "https://computer.example", getRuntimeSlot: () => "primary", fetchFn: send });
  const result = await createDesktopAccountPoolClient(api.forSession(scope)).resetLimit!(memberId, observationId);
  expect(result).toEqual(receipt);
  const [url, init] = send.mock.calls[0]!;
  expect(new URL(url).pathname).toBe(`/api/ai/accounts/pool/${memberId}/reset-limit`);
  expect(new URL(url).searchParams.get("runtime")).toBe("preview");
  expect(init?.method).toBe("POST");
  expect(init?.body).toBe(JSON.stringify({ observationId }));
  expect(new Headers(init?.headers).get(DESKTOP_REQUEST_SESSION_HEADER)).toBe(desktopRequestSessionKey(scope));
});
