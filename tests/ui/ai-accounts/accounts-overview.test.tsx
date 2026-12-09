// @vitest-environment jsdom
// Outcome (Hamed 2026-12-09, Figma 5.5 3063:19360): Settings › Agents & providers › Accounts lists every account
// signed in on this computer, across harnesses, with its usage and reset time, Matrix AI credit, and whether it is
// signed in here. Faults: accounts outside the fallback pool invisible, no reset time, an expired login shown as usable,
// a stale allowance shown as live.
import React from "react";
import "@testing-library/jest-dom/vitest";
import { cleanup, render, screen, within } from "@testing-library/react";
import { afterEach, expect, it } from "vitest";
import type { ProviderAccessSource, ProviderAccount } from "@matrix-os/contracts";
import { AccountsOverview } from "../../../packages/ui/src/ai-accounts/AccountsOverview.js";
import { providerPoolObservations } from "../../../packages/ui/src/ai-accounts/provider-observations.js";
import { snapshot } from "../provider-managed-credit-fixture";

afterEach(cleanup);

const now = Date.parse("2026-12-09T12:00:00Z");

function fixture() {
  const data = snapshot();
  const claudeSource: ProviderAccessSource = { ...data.accessSources[0]!, id: "claude-max", kind: "provider_account",
    providerId: "anthropic", fundingKind: "owner_subscription", accountId: "claude-max", displayName: "Claude Max",
    readiness: { state: "ready", checkedAt: new Date(now).toISOString(), staleAfter: null, action: "none", safeReason: null },
    usage: { kind: "subscription_allowance", authority: "provider_allowance", state: "current", scope: "account",
      usedBasisPoints: 8200, asOf: new Date(now - 30_000).toISOString(), resetsAt: new Date(now + 72 * 60_000).toISOString() } };
  const codexSource: ProviderAccessSource = { ...claudeSource, id: "codex-pro", providerId: "openai", fundingKind: "owner_account",
    accountId: "codex-pro", displayName: "ChatGPT Pro" };
  const base = { authMethod: "terminal" as const, lastCheckedAt: null,
    dependencies: { activeChatCount: 0, resumableChatCount: 0, harnessInstanceCount: 1 } };
  const accounts: ProviderAccount[] = [
    { ...base, id: "claude-max", displayName: "Claude Max · personal", providerId: "anthropic", authState: "authenticated", accessSourceId: "claude-max" },
    { ...base, id: "codex-pro", displayName: "ChatGPT Pro", providerId: "openai", authState: "expired", accessSourceId: "codex-pro" },
  ];
  data.accounts = accounts;
  const credit = data.accessSources[0]!;
  if (credit.usage.kind === "managed_credit") {
    const asOf = new Date(now - 1000).toISOString();
    credit.usage = { ...credit.usage, asOf, chatAvailability: { ...credit.usage.chatAvailability!, asOf } };
  }
  data.accessSources = [...data.accessSources, claudeSource, codexSource];
  data.harnesses = data.harnesses.map((harness) => ({ ...harness,
    accountIds: harness.harness === "claude" ? ["claude-max"] : ["codex-pro"] }));
  return data;
}

it("lists every account on this computer with its usage, reset time and sign-in state", () => {
  const data = fixture();
  render(<AccountsOverview snapshot={data} observations={providerPoolObservations(data, now)} now={now} ranks={{ "claude-max": 1 }} />);
  const list = screen.getByRole("region", { name: "Accounts" });
  const claude = within(list).getByRole("group", { name: "Claude Max · personal" });
  expect(within(claude).getByText("Claude Code · subscription · signed in here")).toBeInTheDocument();
  expect(within(claude).getByRole("progressbar", { name: "Claude Max · personal Allowance" })).toHaveAttribute("aria-valuenow", "82");
  expect(within(claude).getByText(/82% · resets in 1h 12m/)).toBeInTheDocument();
  expect(within(claude).getByText("Fallback 1")).toBeInTheDocument();

  const codex = within(list).getByRole("group", { name: "ChatGPT Pro" });
  expect(within(codex).getByText("Sign in again")).toBeInTheDocument();
  expect(within(codex).getByText("Codex · subscription")).toBeInTheDocument();
  expect(within(codex).queryByRole("progressbar")).toBeNull();

  const credit = within(list).getByRole("group", { name: "Matrix AI credit" });
  expect(within(credit).getByText("$4.00 left")).toBeInTheDocument();
  expect(within(list).getByText("3", { selector: "small" })).toBeInTheDocument();
});

it("shows no usage once the allowance reading has gone stale", () => {
  const data = fixture();
  const later = now + 73 * 60_000;
  render(<AccountsOverview snapshot={data} observations={providerPoolObservations(data, later)} now={later} />);
  const claude = screen.getByRole("group", { name: "Claude Max · personal" });
  expect(within(claude).queryByRole("progressbar")).toBeNull();
  expect(within(claude).getByText("No usage reading yet")).toBeInTheDocument();
});

// "Sign in here" is actionable: it opens that harness's sign-in on this computer (Hamed's per-computer state).
it("opens the harness sign-in from a signed-out account", async () => {
  const { AccountSignInContext } = await import("../../../packages/ui/src/ai-accounts/AccountsOverview.js");
  const { fireEvent } = await import("@testing-library/react");
  const data = fixture();
  const signIn = (await import("vitest")).vi.fn();
  render(<AccountSignInContext.Provider value={signIn}>
    <AccountsOverview snapshot={data} observations={providerPoolObservations(data, now)} now={now} />
  </AccountSignInContext.Provider>);
  fireEvent.click(within(screen.getByRole("group", { name: "ChatGPT Pro" })).getByRole("button", { name: "Sign in again" }));
  expect(signIn).toHaveBeenCalledWith("codex_default", "codex");
});
