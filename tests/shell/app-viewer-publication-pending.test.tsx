// @vitest-environment jsdom

import React from "react";
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { AppViewer } from "@/components/AppViewer";
import { openAppSession } from "@/lib/app-session";

vi.mock("@/hooks/useFileWatcher", () => ({ useFileWatcher: () => undefined }));
vi.mock("@/lib/collaboration-organization-state", () => ({ useCollaborationOrganization: () => ({ status: "none" }) }));
vi.mock("@/hooks/useSocket", () => ({ useSocket: () => ({ send: vi.fn(), subscribe: () => () => undefined }) }));
vi.mock("@/lib/app-session", () => ({ openAppSession: vi.fn(async () => undefined) }));
vi.mock("@/lib/posthog-client", () => ({ capturePostHogEvent: vi.fn() }));

/**
 * Outcome (Web Desktop, Web Canvas, Web Mobile): a Store app opened while its install or update is
 * still settling says so, and opens by itself once the computer has decided.
 * Fault (ENG-764 Codex r10 P1-1 follow-up): the gateway now refuses an unsettled app's session and
 * documents with 409. The viewer treated that like any failed load and left an empty frame for
 * good, with no word of why and no second try.
 */
const APP = "<!doctype html><html><head><title>Folio</title></head><body><script>window.ran = true</script></body></html>";
const PENDING = "<!doctype html><title>Still installing</title><p>This app is still being installed or updated.</p>";
let settled = false;
/** After a rollback the app is gone: its document answers 404. */
let rolledBack = false;
/** The next document answers left: a 503 is a passing gateway failure, not an answer. */
let failNext = 0;

beforeEach(() => {
  settled = false;
  rolledBack = false;
  failNext = 0;
  vi.mocked(openAppSession).mockClear();
  vi.spyOn(console, "warn").mockImplementation(() => undefined);
  vi.stubGlobal("fetch", vi.fn(async (input: string | URL | Request) => {
    const url = String(input);
    if (url.includes("/api/collaboration/")) return Response.json(null);
    if (url.endsWith("/apps/folio/") && failNext > 0) { failNext -= 1; return new Response("Unavailable", { status: 503 }); }
    if (url.endsWith("/apps/folio/") && rolledBack) return new Response("Not found", { status: 404 });
    if (url.endsWith("/apps/folio/")) return settled ? new Response(APP, { headers: { "content-type": "text/html" } }) : new Response(PENDING, { status: 409, headers: { "content-type": "text/html" } });
    return new Response(null, { status: 404 });
  }));
});
afterEach(() => { cleanup(); vi.useRealTimers(); vi.unstubAllGlobals(); vi.restoreAllMocks(); });

describe("AppViewer with a Store app that is still finishing", () => {
  it("says the install is finishing, then opens the app once it has settled", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    const { container } = render(<AppViewer path="apps/folio" />);
    expect(await screen.findByText("Finishing the install")).toBeTruthy();
    expect(container.querySelector("iframe")).toBeNull();

    settled = true;
    await act(async () => { await vi.advanceTimersByTimeAsync(5_000); });
    await waitFor(() => expect(container.querySelector("iframe")?.getAttribute("srcdoc")).toContain("window.ran = true"));
    expect(screen.queryByText("Finishing the install")).toBeNull();
    // The session the gateway refused while it was pending is asked for again before the retry.
    expect(vi.mocked(openAppSession).mock.calls.length).toBeGreaterThanOrEqual(2);
  });

  // Fault (t22n nit on e49fdb892a): the window asked every 5 s forever.
  it("checks less often while it stays pending, then stops and offers Check again", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    render(<AppViewer path="apps/folio" />);
    await screen.findByText("Finishing the install");
    const asked = () => vi.mocked(fetch).mock.calls.filter(([url]) => String(url).endsWith("/apps/folio/")).length;
    const before = asked();
    await act(async () => { await vi.advanceTimersByTimeAsync(5_000); });
    await waitFor(() => expect(asked()).toBe(before + 1));
    await act(async () => { await vi.advanceTimersByTimeAsync(5_000); });
    expect(asked()).toBe(before + 1);
    for (let i = 0; i < 6; i += 1) await act(async () => { await vi.advanceTimersByTimeAsync(20_000); });
    expect(await screen.findByText("Still finishing. Check again later.")).toBeTruthy();
    const stopped = asked();
    await act(async () => { await vi.advanceTimersByTimeAsync(300_000); });
    expect(asked()).toBe(stopped);

    settled = true;
    fireEvent.click(screen.getByRole("button", { name: "Check again" }));
    await waitFor(() => expect(document.querySelector("iframe")?.getAttribute("srcdoc")).toContain("window.ran = true"));
  });

  // Fault (Codex r11 P2-2): only a runnable answer cleared the pending state, so a first install
  // that recovery took back kept saying "Finishing the install" and kept asking.
  it("stops saying the install is finishing once the computer took it back", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    render(<AppViewer path="apps/folio" />);
    await screen.findByText("Finishing the install");
    rolledBack = true;
    await act(async () => { await vi.advanceTimersByTimeAsync(5_000); });
    await waitFor(() => expect(screen.queryByText("Finishing the install")).toBeNull());
    const asked = () => vi.mocked(fetch).mock.calls.filter(([url]) => String(url).endsWith("/apps/folio/")).length;
    const after = asked();
    for (let i = 0; i < 4; i += 1) await act(async () => { await vi.advanceTimersByTimeAsync(20_000); });
    expect(asked()).toBe(after);
  });

  // Fault (Codex r12 P2-1): a 503 on a recheck cleared the pending state and cancelled the
  // remaining checks, so the window stayed blank after the app settled.
  it("keeps finishing through a passing gateway failure and opens the app once it settles", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    const { container } = render(<AppViewer path="apps/folio" />);
    await screen.findByText("Finishing the install");
    failNext = 1;
    await act(async () => { await vi.advanceTimersByTimeAsync(5_000); });
    expect(screen.getByText("Finishing the install")).toBeTruthy();
    settled = true;
    await act(async () => { await vi.advanceTimersByTimeAsync(10_000); });
    await waitFor(() => expect(container.querySelector("iframe")?.getAttribute("srcdoc")).toContain("window.ran = true"));
  });
});
