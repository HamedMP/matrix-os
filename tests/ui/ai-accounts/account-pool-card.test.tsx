// @vitest-environment jsdom
import React from "react";
import { act, cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { providerPoolObservations } from "../../../packages/ui/src/ai-accounts/provider-observations.js";
import { snapshot as fundedSnapshot } from "../provider-managed-credit-fixture.js";
import type { AccountPool, AccountPoolUpdate } from "@matrix-os/contracts/ai-accounts";
import { AccountPoolCard, POOL_UNDO_MS } from "../../../packages/ui/src/ai-accounts/AccountPoolCard.js";
import { createAccountPoolClient, PoolConflictError, type AccountPoolClient } from "../../../packages/ui/src/ai-accounts/pool-client.js";

afterEach(() => { cleanup(); vi.useRealTimers(); });

// Spec 2792 LC-18, Figma 34.11 (3148:94294) / 5.5 (3063:19360). User outcomes:
// reorder applies at once and is saved with the revision; a conflict keeps the
// owner's order with Keep mine / Use theirs; removing has a 5 s Undo; a
// personal subscription is shown as manual only. Faults caught: a silent
// revert on conflict, a delete before the Undo window closes, a stale base.
const id = (n: number) => `00000000-0000-4000-8000-00000000000${n}`;
function pool(revision: number, refs: string[]): AccountPool {
  return {
    harness: "claude", onLimit: "ask", autoContinue: false, revision,
    members: refs.map((ref, index) => ({
      id: id(index + 1), harness: "claude", accountRef: ref, label: ref, provider: "anthropic",
      kind: ref.startsWith("personal") ? "personal_subscription" : "api_key", position: index, enabled: true,
      autoSwitchTarget: !ref.startsWith("personal"),
    })),
  };
}
function client(overrides: Partial<AccountPoolClient> = {}): AccountPoolClient & { updates: AccountPoolUpdate[] } {
  const updates: AccountPoolUpdate[] = [];
  return {
    updates,
    get: vi.fn(async () => pool(3, ["key-a", "personal-max"])),
    update: vi.fn(async (update: AccountPoolUpdate) => { updates.push(update); return pool(update.baseRevision + 1, update.members.map((m) => m.accountRef)); }),
    remove: vi.fn(async () => undefined),
    candidates: vi.fn(async () => [{ accountRef: "matrix-ai-credit", label: "Matrix AI credit", provider: "matrix", kind: "matrix_credit" as const }]),
    ...overrides,
  };
}

describe("AccountPoolCard", () => {
  // t14m 34.11: a personal subscription keeps its recorded position in the order, labelled manual only; it never
  // reorders or becomes Next (auto-switch stays with eligible accounts).
  it("lists members in order and marks a personal subscription manual only", async () => {
    render(<AccountPoolCard client={client()} />);
    const list = await screen.findByRole("list", { name: "Fallback order" });
    const rows = within(list).getAllByRole("listitem");
    expect(rows.map((row) => row.querySelector("strong")?.textContent)).toEqual(["key-a", "personal-max"]);
    expect(rows.map((row) => row.querySelector(".st-pill")?.textContent)).toEqual(["Next", "Manual only"]);
    expect(within(rows[1]!).queryByRole("button", { name: "Reorder personal-max" })).toBeNull();
    expect(within(rows[0]!).getByRole("button", { name: "Reorder key-a" })).toBeTruthy();
    expect(screen.queryByRole("tablist", { name: "Harness" })).toBeNull();
    // Lead 34.11: Figma's Behavior card has three switches; the fixed team-keys rule is a note, not a fourth switch.
    expect(screen.queryByRole("switch", { name: /Shared team workers/ })).toBeNull();
    expect(screen.getByText("Shared team workers always use team keys, never personal subscriptions.")).toBeTruthy();
  });

  it("shows measured account windows and saves the limit rule for the selected harness", async () => {
    const api = client();
    render(<AccountPoolCard client={api} observations={{ "key-a": {
      windows: [{ label: "5h", percent: 82, detail: "82% · resets in 1h 12m" }], inUseBy: 4, harnesses: ["opencode", "pi"],
    } }} />);
    const accounts = await screen.findByRole("region", { name: "Accounts" });
    expect(within(accounts).getByRole("progressbar", { name: "key-a 5h" }).getAttribute("aria-valuenow")).toBe("82");
    expect(within(accounts).getAllByRole("progressbar")).toHaveLength(1);
    expect(within(accounts).getByText("In use · 4 agents")).toBeTruthy();
    expect(within(accounts).getByText("OpenCode, Pi · API key")).toBeTruthy();
    expect(within(accounts).getByText("Claude Code · subscription")).toBeTruthy();
    fireEvent.click(screen.getByRole("switch", { name: "Auto-switch for new runs" }));
    await vi.waitFor(() => expect(api.updates[0]).toMatchObject({ harness: "claude", onLimit: "switch", baseRevision: 3 }));
  });

  it("reorders at once and saves with the current revision", async () => {
    const api = client({ get: vi.fn(async () => pool(3, ["key-a", "personal-max", "key-b"])) });
    render(<AccountPoolCard client={api} />);
    fireEvent.keyDown(await screen.findByRole("button", { name: "Reorder key-b" }), { key: "ArrowUp" });
    const order = () => within(screen.getByRole("list", { name: "Fallback order" })).getAllByRole("listitem").map((row) => row.querySelector("strong")?.textContent);
    // The personal subscription keeps its slot; only eligible accounts swap.
    expect(order()).toEqual(["key-b", "personal-max", "key-a"]);
    await act(async () => undefined);
    expect(api.updates[0]).toMatchObject({ baseRevision: 3, members: [{ accountRef: "key-b" }, { accountRef: "personal-max" }, { accountRef: "key-a" }] });
  });

  it("keeps the owner's order on a conflict and offers Keep mine / Use theirs", async () => {
    const api = client({ get: vi.fn(async () => pool(3, ["key-a", "key-b"])), update: vi.fn().mockRejectedValueOnce(new PoolConflictError()).mockImplementation(async (update: AccountPoolUpdate) => pool(update.baseRevision + 1, update.members.map((m) => m.accountRef))) });
    render(<AccountPoolCard client={api} />);
    fireEvent.keyDown(await screen.findByRole("button", { name: "Reorder key-b" }), { key: "ArrowUp" });
    expect(await screen.findByText(/Changed on another device/)).toBeTruthy();
    expect(screen.getAllByRole("listitem")[0]!.textContent).toContain("key-b");
    fireEvent.click(screen.getByRole("button", { name: "Keep mine" }));
    await vi.waitFor(() => expect(screen.queryByText(/Changed on another device/)).toBeNull());
    expect(screen.getAllByRole("listitem")[0]!.textContent).toContain("key-b");
  });

  it("waits 5 s before removing, and Undo cancels it", async () => {
    const api = client();
    render(<AccountPoolCard client={api} />);
    await screen.findByRole("button", { name: "Remove key-a" });
    vi.useFakeTimers();
    fireEvent.click(screen.getByRole("button", { name: "Remove key-a" }));
    expect(screen.queryByText("key-a")).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Undo" }));
    await act(async () => { vi.advanceTimersByTime(POOL_UNDO_MS + 100); });
    expect(api.remove).not.toHaveBeenCalled();
    expect(screen.getByRole("button", { name: "Remove key-a" })).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Remove key-a" }));
    await act(async () => { vi.advanceTimersByTime(POOL_UNDO_MS + 100); });
    expect(api.remove).toHaveBeenCalledWith(id(1));
  });

  // Figma 34.11 (revised, 3148:94294): "Account pool · Claude Code" over a card of account rows (usage, then
  // Limit reached / Next / Standby), and a separate "Behavior" card holding the switches.
  // Fault: rows without state, or the switches mixed into the order card.
  it("shows the order as Figma rows with state, and the switches in a Behavior card", async () => {
    const api = client({ get: vi.fn(async () => pool(3, ["key-a", "key-b", "key-c"])) });
    const soon = new Date(Date.now() + 2 * 3_600_000 + 14 * 60_000).toISOString();
    render(<AccountPoolCard client={api} observations={{
      "key-a": { windows: [{ label: "5h", percent: 100, detail: "100%", resetsAt: soon }] },
      "key-b": { windows: [{ label: "5h", percent: 41, detail: "41%" }] },
    }} />);
    expect(await screen.findByRole("heading", { name: "Account pool · Claude Code" })).toBeTruthy();
    const rows = within(screen.getByRole("list", { name: "Fallback order" })).getAllByRole("listitem");
    expect(rows.map((row) => row.querySelector(".st-pill")?.textContent)).toEqual(["Limit reached", "Next", "Standby"]);
    expect(rows[0]!.textContent).toContain("5h 100%");
    expect(rows[0]!.textContent).toMatch(/resets in 2h 1[34]m/);
    expect(rows[2]!.textContent).toContain("Pay as you go");
    // No provider-quota reset action exists: reset timing is text only, never a "Reset now" button.
    expect(screen.queryByRole("button", { name: /Reset now/ })).toBeNull();
    const behavior = screen.getByRole("region", { name: "Behavior" });
    expect(within(behavior).getByRole("switch", { name: "Auto-switch for new runs" })).toBeTruthy();
    expect(within(screen.getByRole("list", { name: "Fallback order" })).queryByRole("switch")).toBeNull();
  });

  // Orchestrator 34.11: the harness is a compact picker on the heading's harness name, not a tab row.
  it("switches harness from the picker on the heading", async () => {
    const api = client();
    render(<AccountPoolCard client={api} />);
    const picker = await screen.findByRole("button", { name: "Harness: Claude Code" });
    expect(picker.closest("h3")?.textContent).toContain("Account pool · Claude Code");
    expect(screen.queryByRole("tablist")).toBeNull();
    fireEvent.keyDown(picker, { key: "Enter" });
    fireEvent.click(await screen.findByRole("menuitem", { name: "Codex" }));
    expect(await screen.findByRole("button", { name: "Harness: Codex" })).toBeTruthy();
    await vi.waitFor(() => expect(api.get).toHaveBeenCalledWith("codex", expect.anything()));
  });

  // Figma 34.11 "Reset now" (WS-15 contract): shown only while the pool read carries a local observedLimit for the
  // member; it calls resetLimit(member.id, observedLimit.id) and re-reads the pool, on success or conflict.
  it("names the account after a failed reset and clears the error after a successful retry", async () => {
    const limited = () => {
      const value = pool(3, ["key-a", "key-b"]);
      (value.members[0] as typeof value.members[0] & { observedLimit?: unknown }).observedLimit =
        { id: "obs-1", observedAt: new Date().toISOString(), cooldownUntil: new Date(Date.now() + 3_600_000).toISOString() };
      return value;
    };
    const resetLimit = vi.fn(async () => ({ memberId: id(1), observationId: "obs-1", resetAt: new Date().toISOString() }));
    resetLimit.mockRejectedValueOnce(new Error("pool unavailable"));
    const api = Object.assign(client({ get: vi.fn().mockResolvedValueOnce(limited()).mockResolvedValueOnce(limited())
      .mockResolvedValue(pool(4, ["key-a", "key-b"])) }), { resetLimit });
    render(<AccountPoolCard client={api} />);
    fireEvent.click(await screen.findByRole("button", { name: "Reset now: key-a" }));
    expect((await screen.findByRole("alert")).textContent).toBe("Couldn't reset key-a. Try again.");
    const retry = screen.getByRole("button", { name: "Reset now: key-a" });
    await vi.waitFor(() => expect((retry as HTMLButtonElement).disabled).toBe(false));
    fireEvent.click(retry);
    await vi.waitFor(() => expect(resetLimit).toHaveBeenLastCalledWith(id(1), "obs-1"));
    await vi.waitFor(() => expect(screen.queryByRole("button", { name: "Reset now: key-a" })).toBeNull());
    expect(resetLimit).toHaveBeenCalledTimes(2);
    expect(screen.queryByRole("alert")).toBeNull();
    expect(screen.queryByRole("button", { name: /Reset now: key-b/ })).toBeNull();
  });

  it("adds Matrix AI credit from the candidates", async () => {
    const api = client();
    render(<AccountPoolCard client={api} />);
    const add = await screen.findByRole("button", { name: "Add account" });
    fireEvent.keyDown(add, { key: "Enter" });
    fireEvent.click(await screen.findByRole("menuitem", { name: "Matrix AI credit" }));
    await act(async () => undefined);
    expect(api.updates[0]!.members.map((m) => m.accountRef)).toEqual(["key-a", "personal-max", "matrix-ai-credit"]);
  });

  // t14m 5.5 vs 34.11: the Accounts card carries Figma 5.5's 'When a limit is hit mid-task' choice, wired to the pool's
  // onLimit (auto-switch stays opt-in: Ask me is the default); the pool list below is the fallback order.
  // Fault: a choice that doesn't save, or one out of step with the Behavior card's auto-switch.
  // ui-review 99bb91202a P2: the gateway records only asked/exhausted at a limit today, so the two switching choices are
  // shown but disabled with a Coming soon tip until it honours them; Ask me stays the working default.
  it("shows the limit choice with Ask me working and the switching choices coming soon", async () => {
    const api = client();
    render(<AccountPoolCard client={api} />);
    const group = await screen.findByRole("radiogroup", { name: "When a limit is hit mid-task" });
    expect(within(group).getByRole("radio", { name: "Ask me" }).getAttribute("aria-checked")).toBe("true");
    for (const name of ["Switch account, same model", "Switch agent with a handoff"]) {
      expect(within(group).getByRole("radio", { name }).hasAttribute("disabled")).toBe(true);
    }
    expect(screen.getAllByRole("button", { name: /About .* \(coming soon\)/ })).toHaveLength(2);
    fireEvent.click(within(group).getByRole("radio", { name: "Switch agent with a handoff" }));
    await act(async () => undefined);
    expect(api.updates).toHaveLength(0);
    expect(screen.getByRole("button", { name: "Fallback order" })).toBeTruthy();
  });

  // ui-review 99bb91202a P2: a failed save rolls back to the saved value and says so, instead of keeping the optimistic
  // choice under a misleading "didn't load".
  it("rolls back a failed save and says it couldn't save", async () => {
    vi.spyOn(console, "warn").mockImplementation(() => undefined);
    const api = client({ update: vi.fn(async () => { throw new Error("down"); }) });
    render(<AccountPoolCard client={api} />);
    const toggle = await screen.findByRole("switch", { name: "Auto-switch for new runs" });
    fireEvent.click(toggle);
    expect(await screen.findByText("Couldn't save. Try again.")).toBeTruthy();
    expect(screen.getByRole("switch", { name: "Auto-switch for new runs" }).getAttribute("aria-checked")).toBe("false");
    expect(screen.queryByText(/didn't load/)).toBeNull();
  });

  // Lead 34.11: the credit row's subline names its funding instead of repeating "Matrix AI credit".
  it("labels a Matrix AI credit row and explains when its daily spending period starts", async () => {
    const credit = pool(3, ["key-a"]);
    credit.members.push({ ...credit.members[0]!, id: id(2), accountRef: "matrix-ai-credit", label: "Matrix AI credit", provider: "matrix", kind: "matrix_credit", position: 1 });
    const now = Date.now();
    const data = fundedSnapshot();
    Object.assign(data.accessSources[0]!.usage, { spentTodayMicrousd: 12_000_000, asOf: new Date(now).toISOString() });
    render(<AccountPoolCard client={client({ get: vi.fn(async () => credit) })}
      observations={providerPoolObservations(data, now)} />);
    const rows = within(await screen.findByRole("list", { name: "Fallback order" })).getAllByRole("listitem");
    expect(rows[1]!.querySelector("strong")?.textContent).toBe("Matrix AI credit");
    expect(rows[1]!.querySelector("small")?.textContent).toBe("Prepaid credit");
    expect(within(rows[1]!).getByText("$12.00 today")).toBeTruthy();
    fireEvent.focus(within(rows[1]!).getByRole("button", { name: "About Matrix AI credit usage" }));
    expect((await screen.findByRole("tooltip")).textContent).toBe("Since 00:00 UTC");
  });
});

it("logs malformed conflict JSON and preserves the generic save error", async () => {
  const fetcher = vi.fn()
    .mockResolvedValueOnce(new Response("<html>private upstream detail</html>", { status: 409 }))
    .mockResolvedValueOnce(Response.json({ error: "revision_conflict" }, { status: 409 }));
  const api = createAccountPoolClient(fetcher);
  const update: AccountPoolUpdate = { harness: "claude", onLimit: "ask", autoContinue: false, baseRevision: 3, members: [] };
  const warn = vi.spyOn(console, "warn").mockImplementation(() => undefined);
  try {
    await expect(api.update(update)).rejects.toThrow(/^pool_request_failed_409$/);
    expect(warn).toHaveBeenCalledWith(expect.stringContaining("[ai-accounts]"), "SyntaxError");
    await expect(api.update(update)).rejects.toBeInstanceOf(PoolConflictError);
  } finally {
    warn.mockRestore();
  }
});

// Revised 34.11 (Hamed 15:10, figma-additions-92): auto-switch is opt-in, for new runs only, and turning it off
// returns the pool to asking. Fault: a radio offered handoff/switch as peers with no clear "off".
describe("Revised 34.11 auto-switch", () => {
  it("is off for an asking pool and turns back to asking", async () => {
    const api = client({ get: vi.fn(async () => ({ ...pool(3, ["key-a"]), onLimit: "switch" as const })) });
    render(<AccountPoolCard client={api} />);
    const toggle = await screen.findByRole("switch", { name: "Auto-switch for new runs" });
    expect(toggle.getAttribute("aria-checked")).toBe("true");
    expect(screen.getByText("Order for new runs. Running sessions never switch.")).toBeTruthy();
    fireEvent.click(toggle);
    await vi.waitFor(() => expect(api.updates[0]).toMatchObject({ onLimit: "ask" }));
  });
});

// Revised 34.11 run preferences (WS-15 ae04355683): offer resume and ask before pay-as-you-go save per harness, and
// stay hidden on a gateway that does not report them. Faults: a toggle with no saved preference behind it; a policy
// write that resets the other preference.
// WS-15 5.5 contract (requests/ws15-mid-task-account-switch.md, gateway 9eafd9b992): mid-task switching needs explicit
// consent. Choosing Switch account / Switch agent saves {onLimit, midTaskAutoSwitch: true}; Ask me and the auto-switch
// off toggle clear it; an onLimit saved without consent stays a new-run policy. The two choices stay Coming soon
// until the host passes midTaskSwitchAvailable (WS-5 hosted execution receipt). Faults: a new-run policy shown as a
// mid-task switch; turning auto-switch on that silently opts into mid-task switching; Ask me leaving consent on.
describe("5.5 mid-task switch consent", () => {
  const consented = (onLimit: AccountPool["onLimit"], midTaskAutoSwitch: boolean) =>
    client({ get: vi.fn(async () => ({ ...pool(3, ["key-a"]), onLimit, midTaskAutoSwitch })) });
  const group = () => screen.findByRole("radiogroup", { name: "When a limit is hit mid-task" });

  it("negotiates the consent on policy reads and writes", async () => {
    const fetcher = vi.fn(async () => Response.json({ ...pool(3, []), midTaskAutoSwitch: false }));
    const api = createAccountPoolClient(fetcher);
    await api.get("claude");
    await api.update({ harness: "claude", onLimit: "ask", autoContinue: false, baseRevision: 3, members: [], midTaskAutoSwitch: false });
    for (const [, init] of fetcher.mock.calls as unknown as [string, RequestInit][]) {
      expect(new Headers(init.headers).get("prefer")?.split(",").map((value) => value.trim()))
        .toEqual(["include-member-limits", "include-mid-task-switch"]);
    }
  });

  it("shows a policy saved without consent as Ask me, and a consented one as chosen", async () => {
    render(<AccountPoolCard client={consented("switch", false)} />);
    expect(within(await group()).getByRole("radio", { name: "Ask me" }).getAttribute("aria-checked")).toBe("true");
    cleanup();
    render(<AccountPoolCard client={consented("handoff", true)} />);
    expect(within(await group()).getByRole("radio", { name: "Switch agent with a handoff" }).getAttribute("aria-checked")).toBe("true");
  });

  it("clears consent from Ask me and the off toggle; turning auto-switch on does not consent", async () => {
    const api = consented("handoff", true);
    render(<AccountPoolCard client={api} />);
    fireEvent.click(within(await group()).getByRole("radio", { name: "Ask me" }));
    await vi.waitFor(() => expect(api.updates[0]).toMatchObject({ onLimit: "ask", midTaskAutoSwitch: false }));
    cleanup();
    const off = consented("switch", true);
    render(<AccountPoolCard client={off} />);
    fireEvent.click(await screen.findByRole("switch", { name: "Auto-switch for new runs" }));
    await vi.waitFor(() => expect(off.updates[0]).toMatchObject({ onLimit: "ask", midTaskAutoSwitch: false }));
    cleanup();
    const on = consented("ask", false);
    render(<AccountPoolCard client={on} />);
    fireEvent.click(await screen.findByRole("switch", { name: "Auto-switch for new runs" }));
    await vi.waitFor(() => expect(on.updates[0]).toMatchObject({ onLimit: "switch" }));
    expect(on.updates[0]!.midTaskAutoSwitch).not.toBe(true);
  });

  // t14m/t1jb (WS-5 4a589325ac): both choices are enabled, still opt-in, per harness. Claude's accounts share one
  // instance, so its same-model switch reads 'Not available yet' until per-account Claude instances land.
  // Faults: Claude offered a same-model switch that can't run; handoff left disabled after it shipped.
  it("enables handoff for Claude and marks its same-model switch Not available yet", async () => {
    const api = consented("ask", false);
    render(<AccountPoolCard client={api} midTaskSwitchAvailable />);
    const choices = await group();
    expect(screen.queryAllByRole("button", { name: /\(coming soon\)/ })).toHaveLength(0);
    expect(within(choices).getByRole("radio", { name: "Switch account, same model" }).hasAttribute("disabled")).toBe(true);
    expect(choices.textContent).toContain("Not available yet");
    fireEvent.focus(within(choices).getByRole("button", { name: "About Switch account, same model" }));
    expect((await screen.findByRole("tooltip")).textContent).toMatch(/Claude Code accounts share one instance/);
    fireEvent.click(within(choices).getByRole("radio", { name: "Switch agent with a handoff" }));
    await vi.waitFor(() => expect(api.updates[0]).toMatchObject({ onLimit: "handoff", midTaskAutoSwitch: true }));
  });

  it("offers the same-model switch on a harness with separate instances, and says team seats aren't eligible", async () => {
    const api = client({ get: vi.fn(async (harness) => ({ ...pool(3, ["key-a"]), harness, onLimit: "ask" as const, midTaskAutoSwitch: false })) });
    render(<AccountPoolCard client={api} midTaskSwitchAvailable />);
    fireEvent.keyDown(await screen.findByRole("button", { name: "Harness: Claude Code" }), { key: "Enter" });
    fireEvent.click(await screen.findByRole("menuitem", { name: "Codex" }));
    await screen.findByRole("button", { name: "Harness: Codex" });
    const choices = await group();
    const same = within(choices).getByRole("radio", { name: "Switch account, same model" });
    await vi.waitFor(() => expect(same.hasAttribute("disabled")).toBe(false));
    fireEvent.focus(within(choices).getByRole("button", { name: "About Switch account, same model" }));
    expect((await screen.findByRole("tooltip")).textContent).toMatch(/Team seats aren't eligible/);
    fireEvent.click(same);
    await vi.waitFor(() => expect(api.updates[0]).toMatchObject({ harness: "codex", onLimit: "switch", midTaskAutoSwitch: true }));
  });

  it("says OpenCode and Pi limits aren't detected yet", async () => {
    const api = client({ get: vi.fn(async (harness) => ({ ...pool(3, ["key-a"]), harness, onLimit: "ask" as const, midTaskAutoSwitch: false })) });
    render(<AccountPoolCard client={api} midTaskSwitchAvailable />);
    fireEvent.keyDown(await screen.findByRole("button", { name: "Harness: Claude Code" }), { key: "Enter" });
    fireEvent.click(await screen.findByRole("menuitem", { name: "Pi" }));
    await screen.findByRole("button", { name: "Harness: Pi" });
    fireEvent.focus(within(await group()).getByRole("button", { name: "About Switch agent with a handoff" }));
    expect((await screen.findByRole("tooltip")).textContent).toMatch(/can't detect Pi limits yet/);
  });

  it("keeps the switching choices coming soon on a gateway without the consent, and writes no consent there", async () => {
    const api = client();
    render(<AccountPoolCard client={api} midTaskSwitchAvailable />);
    const choices = await group();
    expect(within(choices).getByRole("radio", { name: "Switch account, same model" }).hasAttribute("disabled")).toBe(true);
    fireEvent.click(await screen.findByRole("switch", { name: "Auto-switch for new runs" }));
    await vi.waitFor(() => expect(api.updates).toHaveLength(1));
    expect(api.updates[0]).not.toHaveProperty("midTaskAutoSwitch");
  });
});

describe("Revised 34.11 run preferences", () => {
  it("binds both toggles where the gateway reports them and writes only the changed one", async () => {
    const api = client({ get: vi.fn(async () => ({ ...pool(3, ["key-a"]), offerResumeOnAnotherAccount: true, askBeforePayAsYouGo: true })) });
    render(<AccountPoolCard client={api} />);
    const resume = await screen.findByRole("switch", { name: "Offer resume on another account" });
    expect(resume.getAttribute("aria-checked")).toBe("true");
    expect(screen.getByRole("switch", { name: "Ask before using pay-as-you-go" }).getAttribute("aria-checked")).toBe("true");
    fireEvent.click(resume);
    await vi.waitFor(() => expect(api.updates[0]).toMatchObject({ offerResumeOnAnotherAccount: false }));
    expect(api.updates[0]).not.toHaveProperty("askBeforePayAsYouGo");
  });

  it("hides them on an older gateway", async () => {
    render(<AccountPoolCard client={client()} />);
    await screen.findByRole("switch", { name: "Auto-switch for new runs" });
    expect(screen.queryByRole("switch", { name: "Offer resume on another account" })).toBeNull();
    expect(screen.queryByRole("switch", { name: "Ask before using pay-as-you-go" })).toBeNull();
  });
});
