// @vitest-environment jsdom

import React from "react";
import "@testing-library/jest-dom/vitest";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { localStamp } from "../../packages/contracts/src/mobile.js";

vi.mock("../../shell/src/components/terminal/TerminalApp.js", () => ({ TerminalApp: () => <div data-testid="terminal-app" /> }));
vi.mock("../../shell/src/components/mobile/MobileShell.js", () => ({ MobileShell: () => <div data-testid="classic-mobile-shell" /> }));
vi.mock("../../shell/src/components/mobile/studio/use-web-mobile-studio-flag.js", () => ({ useWebMobileStudioFlag: () => true, useWebMobileStoreFlag: () => false }));

import { MobileShellSwitch } from "../../shell/src/components/mobile/studio/MobileShellSwitch.js";
import { useMobileShellStore } from "../../shell/src/stores/mobile-shell-store.js";

function json(body: unknown, status = 200) {
  return new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });
}

const today = localStamp(new Date()).localDate;

function routes(daily: () => Response, write?: (path: string) => Promise<Response> | Response) {
  return vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    if (url.includes("/api/auth/computers")) {
      return json({ items: [{ handle: "alice", runtimeSlot: "primary", label: "Main Computer", availability: "available", kind: "customer", gatewayPath: "/vm/alice", capabilities: [] }], hasMore: false, limit: 20, selectedSlot: "primary" });
    }
    if (url.includes(`/api/brain/daily/${today}`)) return daily();
    if (init?.method === "POST" && write) return write(new URL(url).pathname);
    if (url.includes("/api/terminal/workspaces")) return json({ workspaces: [] });
    return json({}, 404);
  });
}

function renderBrain() {
  render(
    <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
      <MobileShellSwitch launchAppPath={null} sharedTerminalScopeId={null} onOpenCommandPalette={() => undefined} cacheScope={undefined as never} />
    </QueryClientProvider>,
  );
}

const firstCapture = {
  id: "aae8f2e7-b587-4e16-9a8b-3b4fe0d827d1",
  clientCaptureId: "ae4e0fa2-7758-422c-aa7d-3e6ee690a26c",
  status: "saved",
  targetPath: `Daily/${today}.md`,
  undoUntil: new Date(Date.now() + 30_000).toISOString(),
  replayed: false,
};
const nextCapture = {
  ...firstCapture,
  id: "37582770-bae8-43df-a781-82cdd0aee69f",
  clientCaptureId: "5c84f63d-1d3d-4c33-9ef7-0c1a8da15f4f",
  targetPath: "People/Ana.md",
};
const firstUndoPath = `/vm/alice/api/brain/captures/${firstCapture.id}/undo`;

function renderBrainWithCaptures(undo: (path: string) => Promise<Response>, captures = [firstCapture]) {
  const queue = [...captures];
  const daily = vi.fn(() => json({ date: today, path: firstCapture.targetPath, note: null, captured: [] }));
  vi.spyOn(globalThis, "fetch").mockImplementation(routes(daily, (path) => {
    if (path === "/vm/alice/api/brain/captures") {
      const capture = queue.shift();
      if (!capture) throw new Error("Unexpected capture request");
      return json(capture);
    }
    return undo(path);
  }));
  renderBrain();
  return daily;
}

async function submitCapture(text: string, label: string) {
  const input = await screen.findByRole("textbox", { name: "Quick capture" });
  fireEvent.change(input, { target: { value: text } });
  await waitFor(() => expect(screen.getByRole("button", { name: "Capture", exact: true })).toBeEnabled());
  fireEvent.click(screen.getByRole("button", { name: "Capture", exact: true }));
  return screen.findByText(label);
}

describe("Web Mobile Brain Today card (M7.1, Figma 3226:7639)", () => {
  beforeEach(() => {
    useMobileShellStore.setState({ tab: "brain", selection: "all", filter: "all", openSession: null, openItem: null, classic: false, classicLaunch: null });
  });
  afterEach(() => {
    cleanup();
    vi.restoreAllMocks();
  });

  it("shows today's note captures newest first, like Native", async () => {
    vi.spyOn(globalThis, "fetch").mockImplementation(routes(() => json({
      date: today, path: `daily/${today}.md`, note: { content: "" },
      captured: [
        { id: "c1", text: "Send the Acme proposal", createdAt: "2026-12-08T08:00:00.000Z" },
        { id: "c2", text: "Gym 18:30", createdAt: "2026-12-08T09:00:00.000Z" },
      ],
    })));
    renderBrain();
    const card = await screen.findByRole("region", { name: /^Today/ });
    expect(within(card).getAllByRole("listitem").map((li) => li.textContent)).toEqual(["Gym 18:30", "Send the Acme proposal"]);
  });

  it("says when today's note is empty, and stays quiet when the computer has no daily note yet", async () => {
    vi.spyOn(globalThis, "fetch").mockImplementation(routes(() => json({ date: today, path: "p", note: null, captured: [] })));
    renderBrain();
    expect(await screen.findByText("Nothing in today's note yet.")).toBeInTheDocument();
    cleanup();
    vi.restoreAllMocks();
    vi.spyOn(globalThis, "fetch").mockImplementation(routes(() => json({}, 404)));
    renderBrain();
    await screen.findByRole("textbox", { name: "Ask your brain" });
    expect(screen.queryByRole("region", { name: /^Today/ })).toBeNull();
  });

  it("keeps the saved receipt during Undo, then lets the user retry a rejected request", async () => {
    const pending = Promise.withResolvers<Response>();
    const undo = vi.fn<(path: string) => Promise<Response>>()
      .mockReturnValueOnce(pending.promise)
      .mockResolvedValueOnce(json({ ...firstCapture, status: "undone" }));
    const daily = renderBrainWithCaptures(undo);
    const receipt = await submitCapture("Review the proposal", "Saved to today's note");

    try {
      fireEvent.click(screen.getByRole("button", { name: "Undo", exact: true }));
      expect(receipt).toBeVisible();
      const pendingButton = screen.getByRole("button", { name: "Undo", exact: true });
      expect(pendingButton).toBeDisabled();
      fireEvent.click(pendingButton);
      expect(undo.mock.calls).toEqual([[firstUndoPath]]);
    } catch (error) {
      await act(async () => pending.resolve(json({ ...firstCapture, status: "undone" })));
      throw error;
    }

    await act(async () => pending.resolve(json({}, 503)));
    expect(await screen.findByRole("alert")).toHaveTextContent(/still shows as saved/i);
    expect(receipt).toBeVisible();
    const retry = screen.getByRole("button", { name: "Undo", exact: true });
    expect(retry).toBeEnabled();
    const readsBeforeRetry = daily.mock.calls.length;
    fireEvent.click(retry);

    await waitFor(() => expect(receipt).not.toBeInTheDocument());
    expect(screen.queryByRole("alert")).toBeNull();
    expect(undo.mock.calls).toEqual([[firstUndoPath], [firstUndoPath]]);
    await waitFor(() => expect(daily.mock.calls.length).toBeGreaterThan(readsBeforeRetry));
  });

  it("keeps the saved receipt and removes Undo after an HTTP 409 conflict", async () => {
    const undo = vi.fn<(path: string) => Promise<Response>>().mockResolvedValueOnce(
      json({ error: "Brain request failed", code: "conflict" }, 409),
    );
    renderBrainWithCaptures(undo);
    const receipt = await submitCapture("Review the proposal", "Saved to today's note");
    fireEvent.click(screen.getByRole("button", { name: "Undo", exact: true }));

    expect(await screen.findByRole("alert")).toHaveTextContent(/undo is no longer available/i);
    expect(receipt).toBeVisible();
    expect(screen.queryByRole("button", { name: "Undo", exact: true })).toBeNull();
    expect(undo.mock.calls).toEqual([[firstUndoPath]]);
  });

  it.each([200, 409, 503])("keeps a newer capture receipt when an earlier Undo settles with HTTP %s", async (status) => {
    const pending = Promise.withResolvers<Response>();
    const undone = json({ ...firstCapture, status: "undone" });
    const undo = vi.fn<(path: string) => Promise<Response>>().mockReturnValueOnce(pending.promise);
    renderBrainWithCaptures(undo, [firstCapture, nextCapture]);
    await submitCapture("Review the proposal", "Saved to today's note");
    fireEvent.click(screen.getByRole("button", { name: "Undo", exact: true }));
    const receipt = await submitCapture("Call Ana", "Saved to People/Ana");

    try {
      expect(screen.getByRole("button", { name: "Undo", exact: true })).toBeDisabled();
    } catch (error) {
      await act(async () => pending.resolve(undone));
      throw error;
    }
    await act(async () => pending.resolve(status === 200 ? undone : json({}, status)));
    expect(receipt).toBeVisible();
    expect(screen.getByRole("button", { name: "Undo", exact: true })).toBeEnabled();
    expect(screen.queryByRole("alert")).toBeNull();
    expect(undo.mock.calls).toEqual([[firstUndoPath]]);
  });
});
