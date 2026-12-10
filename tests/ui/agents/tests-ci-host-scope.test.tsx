// @vitest-environment jsdom
import React from "react";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { TestsCiPanel as WebPanel } from "@/components/agents/TestsCiPanel";
import DesktopPanel from "@desktop/renderer/src/features/agents/TestsCiPanel";

const binding = vi.hoisted(() => {
  const clientFor = vi.fn();
  return {
    clientFor, inbox: { store: () => ({ clientFor }) },
    source: { subscribe: () => () => undefined, getGeneration: vi.fn(() => 1) },
  };
});
vi.mock("@/components/agents/shared", () => ({ webAgentsInbox: binding.inbox, webAgentsSource: binding.source }));
vi.mock("@desktop/renderer/src/features/agents/shared", () => ({ desktopAgentsInbox: binding.inbox, desktopAgentsSource: binding.source }));
vi.mock("@/lib/agent-terminal-open", () => ({ currentDocumentSlot: () => "primary" }));
vi.mock("@desktop/renderer/src/stores/connection", () => ({ useConnection: { getState: () => ({ runtimeSlot: "primary" }) } }));

afterEach(() => { cleanup(); vi.clearAllMocks(); });

it.each([["Web", WebPanel], ["Electron", DesktopPanel]] as const)(
  "%s reads and starts tests on the panel computer when the connected computer has the same project path",
  async (_host, Panel) => {
    const projectPath = "/projects/example";
    const tests = (slot: string) => ({
      state: vi.fn(async () => ({ command: ["pnpm", "test"], latest: null })),
      ci: vi.fn(async () => ({ state: "ok", pr: { number: 7, url: "https://example.test/pull/7" },
        checks: [{ name: slot + " check", state: "pending", startedAt: null, completedAt: null, url: null }] })),
      run: vi.fn(async () => ({
        id: "00000000-0000-4000-8000-000000000201", state: "running", failedOnly: false,
        command: ["pnpm", "test"], framework: "vitest", startedAt: "2026-12-09T15:00:00Z",
        finishedAt: null, exitCode: null, passed: 0, failed: 0, failures: [], moreFailures: 0, passedFiles: [],
      })),
    });
    const primary = { projectTests: tests("primary") };
    const build = { projectTests: tests("build") };
    const clients = new Map([["primary", primary], ["build", build]]);
    binding.source.getGeneration.mockReturnValue(1);
    binding.clientFor.mockImplementation((slot: string) => clients.get(slot) ?? null);
    const context = { computerId: "computer:build", activeTab: null, projectPath, openFile: vi.fn() };
    const view = render(<Panel context={context} />);
    await screen.findByText("build check");
    const run = await screen.findByRole("button", { name: /run tests/i });
    run.focus();
    binding.source.getGeneration.mockReturnValue(2);
    view.rerender(<Panel context={context} />);
    expect(document.activeElement).toBe(run);
    expect(build.projectTests.state).toHaveBeenCalledTimes(1);
    fireEvent.click(run);
    await waitFor(() => expect(build.projectTests.run).toHaveBeenCalledWith(projectPath, false));
    clients.set("build", { projectTests: tests("new owner") });
    binding.source.getGeneration.mockReturnValue(3);
    view.rerender(<Panel context={context} />);
    expect(screen.queryByText("build check")).toBeNull();
    await screen.findByText("new owner check");
    for (const [id, message] of [
      ["computer:removed", "This computer is not connected"],
      ["local", "Tests & CI is unavailable on this local computer"],
      ["ssh:build", "Tests & CI is unavailable on SSH computers"],
    ] as const) {
      view.rerender(<Panel context={{ ...context, computerId: id }} />);
      await screen.findByText(message);
      expect(screen.queryByText("new owner check")).toBeNull();
    }
    view.rerender(<Panel context={{ ...context, computerId: "computer:primary",
      activeTab: { kind: "app", computerId: "computer:build", path: "projects/example" } }} />);
    await screen.findByText("The active tab is on another computer");
    for (const operation of Object.values(primary.projectTests)) expect(operation).not.toHaveBeenCalled();
  },
);
