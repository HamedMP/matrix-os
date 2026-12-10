// @vitest-environment jsdom
import React from "react";
import "@testing-library/jest-dom/vitest";
import { cleanup, render, screen, within } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { DeadlockCard } from "../../../packages/ui/src/agents/DeadlockCard";
import { InboxCoverage } from "../../../packages/ui/src/agents/InboxCoverage";
import { StallInspector } from "../../../packages/ui/src/agents/StallInspector";
import { createAgentsClient } from "../../../packages/ui/src/agents/agents-client";
import { emptyComputerInbox } from "../../../packages/ui/src/agents/inbox-model";
import type { WaitEdge } from "@matrix-os/contracts/agents-orchestration";

afterEach(cleanup);

it("uses the last progress time and preserves the actual waiting line in the frozen terminal output", async () => {
  const lastProgressAt = new Date(Date.now() - 14 * 60_000).toISOString();
  const client = createAgentsClient({ socketUrl: () => "",
    request: async path => Response.json({
      cwd: path.endsWith("?includeCwd=1") ? "projects/ws11" : undefined,
      lastProgressAt, sampledAt: new Date().toISOString(), screenState: "unchanged",
      snapshot: "$ pnpm test\nWaiting for the local test worker…", waits: 0,
    }),
  });
  render(<StallInspector client={client} itemId="stall" title="Release soak" subtitle="claude · Main computer" />);
  const waiting = await screen.findByText("Waiting for the local test worker…", { exact: true });
  expect(waiting.closest("pre")).toBeInTheDocument();
  expect(waiting).toHaveStyle({ color: "var(--agents-stall-waiting, var(--studio-term-yellow, var(--warning, currentColor)))" });
  expect(screen.getByText(/^No screen change for 14m \(watchdog: 10m\)$/i)).toBeVisible();
  expect(screen.getByText(/^\d{2}:\d{2} \(14m ago\)$/)).toBeVisible();
  expect(screen.getByText(/^\d{2}:\d{2}$/, { selector: "time" })).toHaveAttribute("datetime", lastProgressAt);
  expect(screen.getByText("claude · Main computer · ~/projects/ws11")).toBeVisible();
});

it("places the directional edges inside their titled section and uses a separate label for each kind", async () => {
  const engineer = { id: "engineer", name: "Engineer", kind: "node" } as const;
  const ops = { id: "ops", name: "Ops", kind: "node" } as const;
  const leaseExpiresAt = new Date(Date.now() + 2 * 60_000).toISOString();
  const edges: WaitEdge[] = [
    { id: "00000000-0000-4000-8000-000000000001", waiter: engineer, target: ops, reason: "lease", leaseExpiresAt },
    { id: "00000000-0000-4000-8000-000000000002", waiter: ops, target: engineer, reason: "wait_children", leaseExpiresAt },
  ];
  const client = createAgentsClient({ socketUrl: () => "", request: async () => Response.json({ edges }) });
  render(<DeadlockCard client={client} cycleId="test" />);
  const details = within(await screen.findByRole("region", { name: "Active wait edges" }));
  expect(details.getByRole("heading", { name: "Active wait edges · 2" })).toBeVisible();
  const row = within(details.getAllByRole("listitem")[1]!);
  expect(row.getByText("Ops → Engineer", { exact: true })).toHaveClass("font-mono");
  expect(row.getByText("wait-children", { exact: true }).closest(".font-mono")).toBeNull();
  expect(row.getByRole("button", { name: "Cancel wait for Ops on Engineer" })).toBeVisible();
  expect(screen.getByRole("button", { name: "The other waits remain active." }).closest("p")).toBeNull();
});

it("puts the unreachable computer last and shows its last confirmed contact age", () => {
  const build = { ...emptyComputerInbox("build", "Build server"), status: "error" as const,
    connection: "offline" as const, answeredAt: Date.now() - 2 * 60_000 };
  const main = { ...emptyComputerInbox("main", "Main computer"), status: "ready" as const, connection: "live" as const };
  render(<InboxCoverage computers={[build, main]} answered={1} onRetry={vi.fn()} />);
  const tiles = within(screen.getByRole("list", { name: "Computers" })).getAllByRole("listitem");
  expect(tiles[0]).toHaveTextContent("Main computer");
  expect(tiles[1]).toHaveTextContent("Unreachable · 2m ago");
});

it("shows a recent outage age for a computer that has never answered", () => {
  const build = { ...emptyComputerInbox("build", "Build server"), status: "error" as const,
    connection: "offline" as const, unavailableSince: Date.now() - 12_000 };
  const main = { ...emptyComputerInbox("main", "Main computer"), status: "ready" as const, connection: "live" as const };
  render(<InboxCoverage computers={[build, main]} answered={1} onRetry={vi.fn()} />);
  const buildTile = within(screen.getByRole("list", { name: "Computers" })).getAllByRole("listitem")[1];
  expect(buildTile).toHaveTextContent("Unreachable · just now");
});
