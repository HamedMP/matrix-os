// @vitest-environment jsdom
import React from "react";
import "@testing-library/jest-dom/vitest";
import { cleanup, fireEvent, render, screen, within, waitFor } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { AgentsPage } from "../../../packages/ui/src/agents/AgentsPage";
import { emptyComputerInbox } from "../../../packages/ui/src/agents/inbox-model";
import { createAgentsInboxStore } from "../../../packages/ui/src/agents/inbox-store";
import { createAgentsClient } from "../../../packages/ui/src/agents/agents-client";
import { bindBrowserRunsClient, createBrowserRunsFixtureClient } from "../../../packages/ui/src/browser-runs/index";

afterEach(cleanup);

it("opens the active browser counted on a later page when the first page contains only finished runs", async () => {
  const browser = createBrowserRunsFixtureClient();
  const { runs } = await browser.list({ limit: 100 });
  const done = runs.find(row => row.state === "done")!;
  const active = runs.find(row => row.state === "browsing")!;
  const unbind = bindBrowserRunsClient({ ...browser, list: async input => input.cursor
    ? { runs: [active], nextCursor: null }
    : { runs: [done], nextCursor: "next" } });
  const store = createAgentsInboxStore({ computers: [] });
  try {
    render(<AgentsPage store={store} device="web" onOpen={vi.fn()} onBack={vi.fn()} runningSources />);
    fireEvent.click(await screen.findByRole("button", { name: "Browsers 1" }));
    fireEvent.click(await screen.findByTestId("browser-live-tile"));
    expect(await screen.findByRole("heading", { name: "Steps" })).toBeVisible();
  } finally { cleanup(); unbind(); store.stop(); }
});

it("switches between terminal cards, running chats and the real browser tiles without leaving Running", async () => {
  const browser = createBrowserRunsFixtureClient();
  const unbind = bindBrowserRunsClient(browser);
  const computers = ["primary", "build-server"].map(slot => ({ ...emptyComputerInbox(slot, slot === "primary" ? "Main computer" : "Build server"), nodesStatus: "ready" as const }));
  const store = createAgentsInboxStore({ computers: computers.map(({ computerId, name }) => ({
    computerId, name, client: {
      ...createAgentsClient({ request: vi.fn(), socketUrl: () => "ws://localhost" }),
      chatRuns: async () => ({ chats: computerId === "primary" ? [{ id: "chat_A", title: "Budget review", needsYou: true }] : [], truncated: false }),
    },
  })) });
  const open = vi.fn();
  const readyStore = { ...store, getSnapshot: () => computers };
  try {
    const { rerender } = render(<AgentsPage store={readyStore} device="web" onOpen={open} onBack={vi.fn()} runningSources />);
    const filters = within(screen.getByRole("group", { name: "Running filters" }));
    expect(await screen.findByText("Budget review")).toBeVisible();
    expect((await screen.findAllByTestId("browser-live-tile")).length).toBeGreaterThan(0);
    fireEvent.click(await filters.findByRole("button", { name: "Browsers 6" }));
    expect(screen.queryByText("Browsed concur.com")).toBeNull();
    expect(screen.queryByText("Browsed united.com")).toBeNull();
    expect(screen.getByRole("heading", { name: "Running" })).toBeVisible();
    expect(screen.queryByRole("heading", { name: "Browser runs" })).toBeNull();
    expect(screen.queryByText("Budget review")).toBeNull();
    fireEvent.click(screen.getAllByTestId("browser-live-tile")[0]!);
    expect(await screen.findByRole("heading", { name: "Steps" })).toBeVisible();
    fireEvent.keyDown(screen.getByRole("button", { name: "All computers" }), { key: "ArrowDown" });
    fireEvent.click(await screen.findByRole("menuitem", { name: "Build server" }));
    await waitFor(() => {
      expect(screen.getByRole("button", { name: "Browsers 2" })).toHaveAttribute("aria-pressed", "true");
      expect(screen.queryByRole("heading", { name: "Main computer" })).toBeNull();
      expect(screen.getByRole("heading", { name: "build-server" })).toBeVisible();
      expect(screen.queryByRole("heading", { name: "Steps" })).toBeNull();
    });
    fireEvent.keyDown(screen.getByRole("button", { name: "Build server" }), { key: "ArrowDown" });
    fireEvent.click(await screen.findByRole("menuitem", { name: "All computers" }));
    fireEvent.click(screen.getByRole("button", { name: /^Chats/ }));
    expect(await screen.findByText("Budget review")).toBeVisible();
    expect(screen.queryByTestId("browser-live-tile")).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: /Budget review.*Main computer.*Needs you/ }));
    expect(open).toHaveBeenCalledWith({ kind: "chat", chatId: "chat_A" }, { computerId: "primary" });
    fireEvent.click(screen.getByRole("button", { name: /^Terminals/ }));
    expect(screen.queryByText("Budget review")).toBeNull();
    expect(screen.getByTestId("running-empty")).toBeVisible();
    rerender(<AgentsPage store={readyStore} device="web" onOpen={open} onBack={vi.fn()} />);
    expect(screen.queryByRole("group", { name: "Running filters" })).toBeNull();
  } finally { cleanup(); unbind(); store.stop(); }
});
