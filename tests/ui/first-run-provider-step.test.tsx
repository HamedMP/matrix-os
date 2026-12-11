// @vitest-environment jsdom

import React from "react";
import { act, cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { ComputerBindingContext, createComputerBindingStore, type ComputerBinding } from "../../packages/ui/src/computers/computer-binding";
import { FirstRunProviderStep, type FirstRunProviderPort, type FirstRunProviderStatus } from "../../packages/ui/src/agents-providers/FirstRunProviderStep";
import { createFirstRunProviderConsentStore } from "../../packages/ui/src/agents-providers/first-run-provider-consent";

afterEach(() => { cleanup(); vi.restoreAllMocks(); });

const laptop = { id: "computer:laptop", label: "Laptop" };
const main = { id: "computer:primary", label: "Main" };
const initial: FirstRunProviderStatus = {
  providers: [
    { id: "claude", label: "Claude Code", status: "needs_sign_in" },
    { id: "codex", label: "Codex", status: "needs_sign_in" },
    { id: "pi", label: "Pi", status: "not_installed" },
  ],
  adoption: { id: "offer-laptop", expiresAt: "2099-01-01T00:00:00.000Z",
    logins: [{ id: "native-login-a", providerId: "claude", label: "Claude Code" }, { id: "native-login-b", providerId: "codex", label: "Codex" }] },
};
const mixedReceipt = { state: "settled", results: [
  { loginId: "native-login-a", status: "adopted" }, { loginId: "native-login-b", status: "unavailable" },
] } as const;

function binding(computerId: string, runtimeSlot: string): ComputerBinding {
  return { computerId, kind: "hosted", target: { ownerId: "owner", machineId: `machine-${runtimeSlot}`, runtimeSlot },
    signal: new AbortController().signal, generation: 1, request: vi.fn() };
}

function fixture(otherComputerLabel?: string) {
  const laptopBinding = binding(laptop.id, "laptop");
  const mainBinding = binding(main.id, "primary");
  const store = createComputerBindingStore({ status: "bound", binding: laptopBinding });
  const read = vi.fn(async (_binding: ComputerBinding, _signal: AbortSignal) => initial);
  const adopt = vi.fn<FirstRunProviderPort["adopt"]>().mockResolvedValue(mixedReceipt);
  const reconcile = vi.fn<FirstRunProviderPort["reconcile"]>().mockResolvedValue(mixedReceipt);
  const onSkip = vi.fn();
  const onContinue = vi.fn();
  const onOpenSettings = vi.fn();
  const onOpenMatrixAi = vi.fn();
  const onUseFreeStarter = vi.fn();
  const port = { read, adopt, reconcile };
  const consentStore = createFirstRunProviderConsentStore();
  const page = (computer = laptop) => <ComputerBindingContext.Provider value={store}>
    <FirstRunProviderStep key={computer.id} computer={computer} port={port} consentStore={consentStore}
      otherComputerLabel={otherComputerLabel} onSkip={onSkip}
      onContinue={onContinue} onOpenSettings={onOpenSettings} onOpenMatrixAi={onOpenMatrixAi} onUseFreeStarter={onUseFreeStarter} />
  </ComputerBindingContext.Provider>;
  return { laptopBinding, mainBinding, store, read, adopt, reconcile, onSkip, onContinue, onOpenSettings, onOpenMatrixAi, onUseFreeStarter, page };
}

it("shows only the reviewed logins as Found and adopts them with one explicit click", async () => {
  const f = fixture();
  render(f.page());
  expect(await screen.findAllByText("Found", { exact: true })).toHaveLength(2);
  expect(screen.getByText("Not installed", { exact: true })).toBeTruthy();
  const consent = screen.getByRole("region", { name: "Use your existing logins on Laptop?" });
  expect(within(consent).getByText(/Claude Code and Codex/)).toBeTruthy();
  fireEvent.click(within(consent).getByRole("button", { name: "Cancel" }));
  expect(screen.queryByRole("button", { name: "Use existing logins" })).toBeNull();
  expect(f.adopt).not.toHaveBeenCalled();
  fireEvent.click(screen.getByRole("button", { name: "Review existing logins" }));
  fireEvent.click(screen.getByRole("button", { name: "Skip setup" }));
  expect(f.onSkip).toHaveBeenCalledOnce();
  expect(f.adopt).not.toHaveBeenCalled();
  f.read.mockResolvedValueOnce({ providers: [{ id: "claude", label: "Claude Code", status: "ready", modelLabel: "Ready Claude fixture" }, initial.providers[1]!] });
  fireEvent.click(screen.getByRole("button", { name: "Use existing logins" }));
  expect(await screen.findByText("Ready Claude fixture")).toBeTruthy();
  expect(f.adopt).toHaveBeenCalledExactlyOnceWith(f.laptopBinding,
    { offerId: "offer-laptop", loginIds: ["native-login-a", "native-login-b"], idempotencyKey: expect.any(String) }, expect.any(AbortSignal));
  expect(f.read.mock.lastCall?.[0]).toBe(f.laptopBinding);
  fireEvent.click(screen.getByRole("button", { name: "Continue" }));
  expect(f.onContinue).toHaveBeenCalledOnce();
});

it("discards an old read and refuses Settings until the exact selected computer is bound", async () => {
  const f = fixture("Laptop");
  let settleLaptop!: (value: FirstRunProviderStatus) => void;
  f.read.mockImplementationOnce(() => new Promise(resolve => { settleLaptop = resolve; }));
  const view = render(f.page());
  expect(f.read).toHaveBeenCalledOnce();
  view.rerender(f.page(main));
  expect(screen.queryByRole("button", { name: /Sign in on Main/ })).toBeNull();
  await act(async () => { settleLaptop(initial); });
  expect(screen.queryByRole("button", { name: "Use existing logins" })).toBeNull();
  expect(f.read).toHaveBeenCalledTimes(1);

  f.read.mockResolvedValueOnce({ providers: [{ id: "codex", label: "Codex", status: "needs_sign_in" }] });
  act(() => f.store.set({ status: "bound", binding: f.mainBinding }));
  expect(await screen.findByRole("heading", { name: "Agents and logins on Main" })).toBeTruthy();
  expect(screen.queryByText("Claude Code")).toBeNull();
  fireEvent.click(screen.getByRole("button", { name: "Sign in on Main with Codex" }));
  expect(f.onOpenSettings).toHaveBeenCalledExactlyOnceWith(f.mainBinding, "codex");
  expect(f.adopt).not.toHaveBeenCalled();
});

it("reconciles an unknown consent reply using the same offer, selection, and idempotency key", async () => {
  const f = fixture();
  f.adopt.mockRejectedValueOnce(new Error("Connection interrupted"));
  render(f.page());
  fireEvent.click(await screen.findByRole("button", { name: "Use existing logins" }));
  expect(await screen.findByText("The confirmation result is unavailable.")).toBeTruthy();
  f.read.mockResolvedValueOnce({ providers: [
    { id: "claude", label: "Claude Code", status: "signed_in" }, initial.providers[1]!,
  ] });
  fireEvent.click(screen.getByRole("button", { name: "Check result" }));
  expect(await screen.findByText("Signed in")).toBeTruthy();
  expect(f.adopt).toHaveBeenCalledOnce();
  expect(f.reconcile).toHaveBeenCalledExactlyOnceWith(f.laptopBinding, f.adopt.mock.calls[0]?.[1], expect.any(AbortSignal));
  expect(screen.getByText("Needs sign-in")).toBeTruthy();
  const results = screen.getByRole("list", { name: "Confirmation results" });
  expect(within(results).getByText(/Claude Code.*Login connected/)).toBeTruthy();
  expect(within(results).getByText(/Codex.*Existing login unavailable/)).toBeTruthy();
  expect(screen.queryByRole("button", { name: "Continue" })).toBeNull();
});

it("reconciles an unresolved attempt after A → B → A using a read-only recovery on A's new generation", async () => {
  const f = fixture();
  f.adopt.mockRejectedValueOnce(new Error("Reply lost"));
  const view = render(f.page());
  fireEvent.click(await screen.findByRole("button", { name: "Use existing logins" }));
  await screen.findByText("The confirmation result is unavailable.");
  const original = f.adopt.mock.calls[0]?.[1];

  f.read.mockResolvedValueOnce({ providers: [{ id: "pi", label: "Pi", status: "not_installed" }] });
  act(() => f.store.set({ status: "bound", binding: f.mainBinding }));
  view.rerender(f.page(main));
  await screen.findByText("Not installed");
  expect(screen.queryByRole("button", { name: "Check result" })).toBeNull();
  expect(f.reconcile).not.toHaveBeenCalled();

  const renewed = { ...binding(laptop.id, "laptop"), generation: 2 };
  act(() => f.store.set({ status: "bound", binding: renewed }));
  view.rerender(f.page());
  const recovery = await screen.findByRole("button", { name: "Check result" });
  expect(screen.queryByRole("button", { name: "Use existing logins" })).toBeNull();
  fireEvent.click(recovery);
  await screen.findByRole("list", { name: "Confirmation results" });
  expect(f.reconcile).toHaveBeenCalledExactlyOnceWith(renewed, original, expect.any(AbortSignal));
  expect(f.adopt).toHaveBeenCalledOnce();
});

it("does not recover an old attempt under a different owner for the same computer ID", async () => {
  const f = fixture();
  f.adopt.mockRejectedValueOnce(new Error("Reply lost"));
  render(f.page());
  fireEvent.click(await screen.findByRole("button", { name: "Use existing logins" }));
  await screen.findByText("The confirmation result is unavailable.");
  const replacement = { ...binding(laptop.id, "laptop"), generation: 2,
    target: { ...f.laptopBinding.target, ownerId: "replacement-owner" } };
  f.read.mockResolvedValueOnce({ providers: [{ id: "claude", label: "Claude Code", status: "unavailable" }] });
  act(() => f.store.set({ status: "bound", binding: replacement }));
  await screen.findByText("Unavailable");
  expect(screen.queryByRole("button", { name: "Check result" })).toBeNull();
  expect(f.reconcile).not.toHaveBeenCalled();
  expect(f.adopt).toHaveBeenCalledOnce();
});

it("keeps an all-unavailable terminal receipt distinct from readiness", async () => {
  const f = fixture();
  f.adopt.mockResolvedValueOnce({ state: "settled", results: [
    { loginId: "native-login-a", status: "unavailable" }, { loginId: "native-login-b", status: "unavailable" },
  ] });
  render(f.page());
  const approve = await screen.findByRole("button", { name: "Use existing logins" });
  f.read.mockResolvedValueOnce({ providers: initial.providers.map(row => ({ ...row, status: "unavailable" })) });
  fireEvent.click(approve);
  const results = await screen.findByRole("list", { name: "Confirmation results" });
  expect(within(results).getAllByText(/Existing login unavailable/)).toHaveLength(2);
  expect(await screen.findAllByText("Unavailable", { exact: true })).toHaveLength(3);
  expect(screen.queryByRole("button", { name: "Continue" })).toBeNull();
  expect(screen.getByRole("button", { name: "Skip setup" })).toBeTruthy();
});

it("ignores a retired confirmation result after switching computers", async () => {
  const f = fixture();
  let settle!: (result: typeof mixedReceipt) => void;
  f.adopt.mockImplementationOnce(() => new Promise(resolve => { settle = resolve; }));
  const view = render(f.page());
  fireEvent.click(await screen.findByRole("button", { name: "Use existing logins" }));
  const retiredSignal = f.adopt.mock.calls[0]?.[2];
  view.rerender(f.page(main));
  f.read.mockResolvedValueOnce({ providers: [{ id: "codex", label: "Codex", status: "not_installed" }] });
  act(() => f.store.set({ status: "bound", binding: f.mainBinding }));
  expect(await screen.findByText("Not installed")).toBeTruthy();
  await act(async () => { settle(mixedReceipt); });
  expect(retiredSignal?.aborted).toBe(true);
  expect(f.adopt).toHaveBeenCalledOnce();
  expect(f.read.mock.calls.map(([computer]) => computer)).toEqual([f.laptopBinding, f.mainBinding]);
  expect(screen.queryByRole("region", { name: "Use your existing logins on Laptop?" })).toBeNull();
});

it("requires a fresh review when the displayed consent expires", async () => {
  const f = fixture();
  const clock = vi.spyOn(Date, "now");
  render(f.page());
  const approve = await screen.findByRole("button", { name: "Use existing logins" });
  const newOffer = { ...initial.adoption!, id: "fresh-laptop-offer", expiresAt: "2099-01-03T00:00:00.000Z" };
  clock.mockReturnValue(Date.parse("2099-01-02T00:00:00.000Z"));
  f.read.mockResolvedValueOnce({ ...initial, adoption: newOffer });
  fireEvent.click(approve);
  expect(await screen.findByText("Review the current logins before confirming again.")).toBeTruthy();
  expect(f.adopt).not.toHaveBeenCalled();
  fireEvent.click(await screen.findByRole("button", { name: "Use existing logins" }));
  expect(f.adopt.mock.lastCall?.[1].offerId).toBe("fresh-laptop-offer");
});

it("shows the three account choices and keeps every action bound to the selected computer", async () => {
  const f = fixture();
  f.read.mockResolvedValueOnce({ loginDiscovery: "none", freeStarter: { modelId: "fixture-free", modelLabel: "Fixture Free Model" }, providers: [
    { id: "opencode", label: "OpenCode", status: "ready", modelLabel: "Fixture Free Model" },
    { id: "matrix-ai", label: "Matrix AI", status: "credit_required" },
  ] });
  const view = render(f.page());
  expect(await screen.findByRole("heading", { name: "How should agents think?" })).toBeTruthy();
  expect(screen.getAllByText(/Fixture Free Model/).length).toBeGreaterThan(0);
  expect(screen.getAllByText("Credit required").length).toBeGreaterThan(0);
  fireEvent.click(screen.getByRole("button", { name: "Choose provider…" }));
  expect(f.onOpenSettings).toHaveBeenCalledExactlyOnceWith(f.laptopBinding);
  fireEvent.click(screen.getByRole("button", { name: "Use the free starter" }));
  expect(f.onUseFreeStarter).toHaveBeenCalledExactlyOnceWith(f.laptopBinding, "fixture-free");
  view.rerender(f.page(main));
  expect(screen.queryByText("Fixture Free Model")).toBeNull();
  expect(screen.getByText("Provider setup is unavailable on this computer.")).toBeTruthy();
  fireEvent.click(screen.getByRole("button", { name: "Skip setup" }));
  expect(f.onSkip).toHaveBeenCalledOnce();
  expect(f.adopt).not.toHaveBeenCalled();
});

it("keeps the free starter inactive until the selected runtime supplies a ready model", async () => {
  const f = fixture();
  f.read.mockResolvedValueOnce({ loginDiscovery: "none", providers: [
    { id: "opencode", label: "OpenCode", status: "ready", modelLabel: "Fixture configured model" },
    { id: "matrix-ai", label: "Matrix AI", status: "needs_sign_in" },
  ] });
  render(f.page());
  const free = await screen.findByRole<HTMLButtonElement>("button", { name: "Use the free starter" });
  expect(free.disabled).toBe(true);
  fireEvent.click(free);
  expect(f.onUseFreeStarter).not.toHaveBeenCalled();
  fireEvent.click(screen.getByRole("button", { name: "Sign in and use Matrix AI" }));
  expect(f.onOpenMatrixAi).toHaveBeenCalledExactlyOnceWith(f.laptopBinding);
  expect(f.adopt).not.toHaveBeenCalled();
});
