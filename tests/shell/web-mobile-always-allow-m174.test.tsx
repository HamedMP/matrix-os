// @vitest-environment jsdom

import React from "react";
import "@testing-library/jest-dom/vitest";
import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { MobilePendingPermissionSchema, type StudioComputer } from "../../packages/contracts/src/mobile.js";

import { WebAlwaysAllowSheet } from "../../shell/src/components/mobile/studio/WebAlwaysAllowSheet.js";

const home: StudioComputer = { id: "alice:primary", handle: "alice", slot: "primary", label: "Main computer", kind: "customer", availability: "available", baseUrl: "https://app.matrix-os.com/vm/alice" };
const pending = MobilePendingPermissionSchema.parse({
  approvalId: "apr_1", agentLabel: "ux-pass", harness: "antigravity", computerName: "Main", projectLabel: "matrix-os",
  command: "pnpm vitest run tests/ui", commandKind: "run_tests", hardDeny: null, detail: "bound · 1:42 left", suggestedPrefix: ["pnpm", "vitest"], ruleCapReached: false,
});

describe("Web Mobile Always allow (M17.4, Figma 3327:219876)", () => {
  afterEach(() => {
    cleanup();
    vi.restoreAllMocks();
  });

  it("offers this agent or the whole project and makes the rule", async () => {
    const fetchMock = vi.spyOn(globalThis, "fetch").mockResolvedValue(new Response(JSON.stringify({ id: "rule_1" }), { status: 200 }));
    const onDone = vi.fn();
    render(<WebAlwaysAllowSheet home={home} pending={pending} open onOpenChange={() => undefined} onDone={onDone} />);
    expect(screen.getByText('Always allow "Run tests"')).toBeInTheDocument();
    expect(screen.getByText("Run tests · pnpm vitest run tests/ui")).toBeInTheDocument();
    const scopes = screen.getByRole("radiogroup", { name: "Allow for" });
    expect(within(scopes).getAllByRole("radio").map((r) => [r.textContent, r.getAttribute("aria-checked")])).toEqual([
      ["For ux-pass onlyFollows across moves", "true"],
      ["All agents in matrix-osProject rule", "false"],
    ]);
    fireEvent.click(within(scopes).getAllByRole("radio")[1]!);
    fireEvent.click(screen.getByRole("button", { name: "Always allow" }));
    await vi.waitFor(() => expect(onDone).toHaveBeenCalled());
    const [url, init] = fetchMock.mock.calls[0]!;
    expect(String(url)).toBe("https://app.matrix-os.com/vm/alice/api/v1/agents.rules.create");
    expect(JSON.parse(String(init?.body))).toEqual({ approvalId: "apr_1", scope: "project", matchPrefix: ["pnpm", "vitest"] });
  });

  it("never makes a rule for a hard-deny kind", () => {
    render(<WebAlwaysAllowSheet home={home} pending={{ ...pending, commandKind: null, hardDeny: "git_force_push" }} open onOpenChange={() => undefined} onDone={vi.fn()} />);
    expect(screen.getByText("This can't become a rule. Approve it each time.")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Always allow" })).toBeDisabled();
  });
});
