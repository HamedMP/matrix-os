// @vitest-environment jsdom
import React from "react";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { desktopRequestSessionKey, DESKTOP_REQUEST_SESSION_HEADER } from "../../desktop/src/shared/request-session";
import { createApiClient } from "../../desktop/src/renderer/src/lib/api";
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
  fireEvent.click(await screen.findByRole("radio", { name: /Switch account, same model/ }));
  await waitFor(() => expect(send.mock.calls.some(([, init]) => init?.method === "PUT")).toBe(true));
  for (const [url, init] of send.mock.calls) {
    expect(new URL(url).searchParams.get("runtime")).toBe(scope.runtimeSlot);
    expect(new Headers(init?.headers).get(DESKTOP_REQUEST_SESSION_HEADER)).toBe(desktopRequestSessionKey(scope));
  }
});
