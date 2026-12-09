// @vitest-environment jsdom
import React from "react";
import "@testing-library/jest-dom/vitest";
import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { AgentsPage } from "../../../packages/ui/src/agents/AgentsPage";
import { emptyComputerInbox } from "../../../packages/ui/src/agents/inbox-model";
import type { AgentsInboxStore } from "../../../packages/ui/src/agents/inbox-store";
import { bindBrowserRunsClient, createBrowserRunsFixtureClient } from "../../../packages/ui/src/browser-runs";

afterEach(cleanup);

it("switches between terminal cards, running chats and the real browser tiles without leaving Running", async () => {
  const browser = createBrowserRunsFixtureClient();
  const unbind = bindBrowserRunsClient(browser);
  const computers = [{ ...emptyComputerInbox("primary", "Main computer"), nodesStatus: "ready" as const }];
  const chatRuns = vi.fn(async () => ({ chats: [{id: "chat_A", title: "Budget review"}], truncated: false }));
  const store = { getSnapshot: () => computers, subscribe: () => () => {}, opened: vi.fn(),
    clientFor: () => ({ chatRuns }), workspaceProjects: vi.fn() } as unknown as AgentsInboxStore;
  try {
    const { rerender } = render(<AgentsPage store={store} device="web" onOpen={vi.fn()} onBack={vi.fn()} runningSources />);
    const filters = within(screen.getByRole("group", { name: "Running filters" }));
    expect(await screen.findByText("Budget review")).toBeVisible();
    expect((await screen.findAllByTestId("browser-live-tile")).length).toBeGreaterThan(0);
    fireEvent.click(filters.getByRole("button", { name: /^Browsers/ }));
    expect(screen.getByRole("heading", { name: "Running" })).toBeVisible();
    expect(screen.queryByRole("heading", { name: "Browser runs" })).toBeNull();
    expect(screen.queryByText("Budget review")).toBeNull();
    fireEvent.click(screen.getAllByTestId("browser-live-tile")[0]!);
    expect(await screen.findByRole("heading", { name: "Steps" })).toBeVisible();
    fireEvent.click(filters.getByRole("button", { name: /^Chats/ }));
    expect(await screen.findByText("Budget review")).toBeVisible();
    expect(screen.queryByTestId("browser-live-tile")).toBeNull();
    fireEvent.click(filters.getByRole("button", { name: /^Terminals/ }));
    expect(screen.queryByText("Budget review")).toBeNull();
    expect(screen.getByTestId("running-empty")).toBeVisible();
    rerender(<AgentsPage store={store} device="web" onOpen={vi.fn()} onBack={vi.fn()} />);
    expect(screen.queryByRole("group", { name: "Running filters" })).toBeNull();
  } finally { unbind(); }
});
