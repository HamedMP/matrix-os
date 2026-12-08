// @vitest-environment jsdom
import React from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import "@testing-library/jest-dom/vitest";
import { RabbitMark } from "../../../packages/ui/src/matrix-agent/RabbitMark";
import { RabbitBadge } from "../../../packages/ui/src/matrix-agent/RabbitBadge";
import { createMatrixAgentStore, MatrixAgentStoreProvider } from "../../../packages/ui/src/matrix-agent/matrix-agent-store";
import type { AgentInboxModel } from "../../../packages/ui/src/agent-inbox-model";

const NOW = Date.parse("2026-12-08T08:00:00Z");
function inbox(needs: number, running = 0): AgentInboxModel {
  const items = [
    ...Array.from({ length: needs }, (_, index) => ({ key: `n${index}`, group: "needs" as const, pill: "Approval" as const, avatar: "claude" as const, title: `need ${index}`, subline: [], at: new Date(NOW - 1000 * (index + 1)).toISOString() })),
    ...Array.from({ length: running }, (_, index) => ({ key: `r${index}`, group: "running" as const, pill: "Running" as const, avatar: "codex" as const, title: `run ${index}`, subline: [], at: new Date(NOW).toISOString() })),
  ];
  return { items, counts: { all: items.length, needs, running, done: 0 }, truncated: false };
}

afterEach(cleanup);

describe("RabbitMark", () => {
  it("renders idle without a badge or dot", () => {
    const store = createMatrixAgentStore({ now: () => NOW });
    render(<MatrixAgentStoreProvider store={store}><RabbitMark /></MatrixAgentStoreProvider>);
    const button = screen.getByRole("button", { name: "Matrix agent" });
    expect(button).toHaveAttribute("data-state", "idle");
    expect(screen.queryByTestId("rabbit-needs-dot")).toBeNull();
    expect(screen.queryByText("0")).toBeNull();
  });

  it("shows the working ring and the needs-you dot from the inbox", () => {
    const store = createMatrixAgentStore({ now: () => NOW });
    render(<MatrixAgentStoreProvider store={store}><RabbitMark /></MatrixAgentStoreProvider>);
    act(() => store.setInbox(inbox(0, 2)));
    expect(screen.getByRole("button", { name: "Matrix agent, working" })).toHaveAttribute("data-state", "working");
    expect(screen.getByTestId("rabbit-working-ring")).toBeInTheDocument();
    act(() => store.setInbox(inbox(2, 1)));
    expect(screen.getByRole("button", { name: "Matrix agent, 2 need you" })).toHaveAttribute("data-state", "needs");
    expect(screen.getByTestId("rabbit-needs-dot")).toBeInTheDocument();
  });

  it("renders the top-bar dot and the minimized badge from one store update", () => {
    const store = createMatrixAgentStore({ now: () => NOW });
    const commits: string[] = [];
    function Probe() {
      return <React.Profiler id="pair" onRender={() => commits.push("commit")}><RabbitMark /><RabbitBadge /></React.Profiler>;
    }
    render(<MatrixAgentStoreProvider store={store}><Probe /></MatrixAgentStoreProvider>);
    commits.length = 0;
    act(() => store.setInbox(inbox(3)));
    expect(screen.getByRole("button", { name: "Matrix agent, 3 need you" })).toBeInTheDocument();
    expect(screen.getByTestId("rabbit-badge")).toHaveTextContent("3");
    expect(commits).toHaveLength(1);
  });

  it("hides the badge entirely when nothing needs you", () => {
    const store = createMatrixAgentStore({ now: () => NOW });
    render(<MatrixAgentStoreProvider store={store}><RabbitBadge /></MatrixAgentStoreProvider>);
    act(() => store.setInbox(inbox(0, 3)));
    expect(screen.queryByTestId("rabbit-badge")).toBeNull();
  });

  it("opens the agent on click", () => {
    const store = createMatrixAgentStore({ now: () => NOW });
    const onOpen = vi.fn();
    render(<MatrixAgentStoreProvider store={store}><RabbitMark onOpen={onOpen} /></MatrixAgentStoreProvider>);
    fireEvent.click(screen.getByRole("button", { name: "Matrix agent" }));
    expect(store.getSnapshot().open).toBe(true);
    expect(onOpen).toHaveBeenCalledTimes(1);
    expect(store.getState()).toBe("open");
  });

  it("keeps the ring static under reduced motion through CSS", async () => {
    const { readFile } = await import("node:fs/promises");
    const { resolve } = await import("node:path");
    const css = await readFile(resolve(process.cwd(), "packages/ui/src/matrix-agent/matrix-agent.css"), "utf8");
    expect(css).toMatch(/@media \(prefers-reduced-motion: reduce\)[\s\S]*matrix-agent-ring[\s\S]*animation: none/);
    expect(css).toMatch(/2\.4s/);
  });
});
