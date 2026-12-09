// @vitest-environment jsdom
import React from "react";
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import { PermissionRulesPage, createMissionFixtureClient } from "../../../packages/ui/src/mission-control/index.js";

const NOW = new Date("2026-12-09T10:00:00.000Z");
const now = () => NOW;
afterEach(cleanup);

describe("85.9 Settings › Permission rules", () => {
  it("groups agent and project rules, locks the hard denies, and revokes after the server confirms", async () => {
    const fixture = createMissionFixtureClient({ now });
    render(<PermissionRulesPage client={fixture} now={NOW} />);
    expect(await screen.findByRole("tab", { name: "All rules · 4" })).toBeTruthy();
    const agentRules = screen.getByRole("region", { name: "Agent rules" });
    expect(within(agentRules).getByText("Run tests · pnpm vitest run …")).toBeTruthy();
    expect(within(agentRules).getByText("ux-pass · 14× · 3m ago")).toBeTruthy();
    expect(within(agentRules).getByText("ws9-d2-runs · 6× · 1h ago · 5d left")).toBeTruthy();
    expect(within(screen.getByRole("region", { name: "Project rules" })).getByText("Project · kiki")).toBeTruthy();
    expect(within(screen.getByRole("region", { name: "Hard denies" })).getAllByText("Never allowed")).toHaveLength(3);
    fireEvent.click(within(agentRules).getAllByRole("button", { name: "Revoke" })[0]!);
    await waitFor(() => expect(screen.getByRole("tab", { name: "All rules · 3" })).toBeTruthy());
    fireEvent.click(screen.getByRole("tab", { name: "Audit log" }));
    expect(screen.getByRole("region", { name: "Audit log" })).toBeTruthy();
  });

  it("shows the empty state with no rules", async () => {
    render(<PermissionRulesPage client={createMissionFixtureClient({ scenario: "empty" })} />);
    expect(await screen.findByText("No standing rules")).toBeTruthy();
  });
});
