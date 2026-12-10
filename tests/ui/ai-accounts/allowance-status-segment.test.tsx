// @vitest-environment jsdom
// Outcome (Hamed 2026-12-09: "see my Codex, Claude and Gemini usage right away"; phase plan: CodexBar-style compact
// view): the Studio status bar always shows the tightest subscription window, and its popover lists every signed-in
// account's windows with reset times and a way to Accounts. Faults: usage only visible deep in Settings; a signed-out
// or stale reading shown as live; the segment shown with nothing to say.
import React from "react";
import "@testing-library/jest-dom/vitest";
import { act, cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import type { ProviderAccessSource, ProviderAccount } from "@matrix-os/contracts";
import { AllowanceStatusSegment } from "../../../packages/ui/src/ai-accounts/AllowanceStatusSegment.js";
import { snapshot } from "../provider-managed-credit-fixture";

afterEach(cleanup);

function fixture(now: number, signedIn = true) {
  const data = snapshot();
  const source: ProviderAccessSource = { ...data.accessSources[0]!, id: "claude-max", kind: "provider_account",
    providerId: "anthropic", fundingKind: "owner_subscription", accountId: "claude-max", displayName: "Claude Max",
    readiness: { state: "ready", checkedAt: new Date(now).toISOString(), staleAfter: null, action: "none", safeReason: null },
    usage: { kind: "subscription_allowance", authority: "provider_allowance", state: "current", scope: "account",
      usedBasisPoints: 8200, asOf: new Date(now - 1000).toISOString(), resetsAt: new Date(now + 72 * 60_000).toISOString(), windows: [
        { id: "five_hour", label: "5h", usedBasisPoints: 8200, resetsAt: new Date(now + 72 * 60_000).toISOString() },
        { id: "seven_day", label: "Week", usedBasisPoints: 4600, resetsAt: new Date(now + 3 * 86_400_000).toISOString() },
      ] } };
  const account: ProviderAccount = { id: "claude-max", displayName: "Claude Max", providerId: "anthropic", authMethod: "terminal",
    authState: signedIn ? "authenticated" : "expired", accessSourceId: source.id, lastCheckedAt: null,
    dependencies: { activeChatCount: 0, resumableChatCount: 0, harnessInstanceCount: 1 } };
  data.accounts = [account];
  data.accessSources = [...data.accessSources, source];
  data.harnesses = data.harnesses.map((harness) => ({ ...harness, accountIds: harness.harness === "claude" ? ["claude-max"] : [] }));
  return data;
}

it("shows the tightest window and lists every window with its reset", async () => {
  const now = Date.now();
  const onOpenAccounts = vi.fn();
  render(<AllowanceStatusSegment load={async () => fixture(now)} onOpenAccounts={onOpenAccounts} />);
  const button = await screen.findByRole("button", { name: /Claude Code 5h 82% used/ });
  expect(button).toHaveTextContent("Claude Code 5h 82%");
  fireEvent.click(button);
  // Figma 18.8 `3086:37078`: per-account rows, compact window captions, credit, and Usage settings.
  const popover = screen.getByRole("dialog", { name: "Usage" });
  const claude = within(popover).getByRole("group", { name: "Claude Code Claude Max" });
  expect(within(claude).getByText(/^Week 46% · 3d/)).toBeInTheDocument();
  expect(within(claude).getByText(/^5h 82% · 1h 1[12]m$/)).toBeInTheDocument();
  expect(within(popover).getByRole("group", { name: "Matrix AI credit" })).toBeInTheDocument();
  fireEvent.click(within(popover).getByRole("button", { name: "Usage settings" }));
  expect(onOpenAccounts).toHaveBeenCalled();
});

it("stays hidden when no signed-in account has a current reading", async () => {
  const now = Date.now();
  const load = vi.fn(async () => fixture(now, false));
  const { container } = render(<AllowanceStatusSegment load={load} />);
  await act(async () => { await Promise.resolve(); });
  expect(load).toHaveBeenCalled();
  expect(container).toBeEmptyDOMElement();
});
