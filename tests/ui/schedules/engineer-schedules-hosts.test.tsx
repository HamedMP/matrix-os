// @vitest-environment jsdom
import React from "react";
import "@testing-library/jest-dom/vitest";
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { StudioTabRef } from "@matrix-os/contracts/studio";
import { CHAT_EXPECTED_TARGET_HEADER, encodeChatExpectedTargetHeader } from "@matrix-os/contracts";
import { createActions, railItems, resolveTabSurface, studioCommands, type StudioHost } from "@matrix-os/ui/studio";
import { ComputerBindingContext, createBindingRequest, createComputerBindingStore, type ComputerBindingSource } from "../../../packages/ui/src/computers/computer-binding.js";
import { bindWebSchedulesComputer, registerSchedulesWebStudio } from "../../../shell/src/components/schedules/schedules-studio.js";
import { bindDesktopSchedulesComputer, registerSchedulesDesktopStudio } from "../../../desktop/src/renderer/src/features/schedules/schedules-studio.js";

const slots = vi.hoisted(() => ({ value: "owned-laptop" }));
const explicit = vi.hoisted(() => ({ factory: null as null | ((slot: string, signal: AbortSignal) => Promise<unknown>) }));
vi.mock("@/hooks/useWindowManager", () => ({ useWindowManager: { getState: () => ({ closeWindow: vi.fn() }) } }));
const documentGatewayUrl = () => slots.value === "primary" ? "https://example.test" : `https://example.test/vm/owner/~runtime/${slots.value}`;
vi.mock("@/lib/gateway", () => ({ getGatewayUrl: () => documentGatewayUrl() }));
vi.mock("@/components/settings/sections/WebComputerBindingProvider", () => ({ useWebHostedComputerBindingFactory: () => explicit.factory }));
vi.mock("../../../desktop/src/renderer/src/stores/tabs", () => ({ useTabs: { getState: () => ({ closeTab: vi.fn() }) } }));
vi.mock("../../../desktop/src/renderer/src/stores/connection", () => ({ useConnection: { getState: () => ({ runtimeSlot: slots.value, api: null }) } }));

const ROUTINE_ID = "rt_0123456789abcdef01234567";
const routine = {
  routineId: ROUTINE_ID, botId: "bot_abcdef12", chatId: "chat_laptop",
  proposal: {
    name: "Laptop release audit", prompt: "Check the release", schedule: { kind: "cron", expr: "0 9 * * *", tz: "UTC" },
    selection: { instanceId: "matrix_chatgpt_plan", model: "gpt-5" }, authorizedEffects: ["read"],
  },
  computerId: "machine-owned-laptop", status: "active", revision: 3, nextFireAt: "2026-12-13T09:00:00.000Z",
  requiresReview: false, targetAvailable: true, sourceAvailable: true, lastFire: null,
};
const fire = {
  fireId: "fire_0123456789abcdef01234567", taskId: "task_0123456789abcdef01234567",
  scheduledFor: "2026-12-11T09:00:00.000Z", status: "completed", attempts: 1, failureCode: null,
  updatedAt: "2026-12-11T09:00:40.000Z",
};
const json = (body: unknown, init?: ResponseInit) => Response.json(body, init);

function boundComputer(slot: string, generation: number, transport: Parameters<typeof createBindingRequest>[0]["transport"]) {
  const lifetime = new AbortController();
  const target = { ownerId: "owner", machineId: `machine-${slot}`, runtimeSlot: slot };
  return { lifetime, binding: { kind: "hosted" as const, computerId: `computer:${slot}`, target, generation,
    documentGatewayUrl: documentGatewayUrl(), gatewayUrl: `https://example.test/vm/owner/~runtime/${slot}`,
    requestWhen: vi.fn(),
    signal: lifetime.signal, request: createBindingRequest({ target, signal: lifetime.signal, transport }) } };
}

let unregister: (() => void) | undefined;
afterEach(() => { cleanup(); unregister?.(); unregister = undefined; slots.value = "owned-laptop"; explicit.factory = null; vi.restoreAllMocks(); });

function registerWeb(host: StudioHost, document: ComputerBindingSource) {
  const unbind = bindWebSchedulesComputer("all", document);
  const unregister = registerSchedulesWebStudio(host);
  return () => { unregister(); unbind(); };
}

describe.each([["Web", registerWeb], ["Electron", registerSchedulesDesktopStudio]] as const)("%s engineer Schedules", (_name, register) => {
  it("routes rail, palette, routine detail and run Chat to the selected authenticated slot", async () => {
    let active = true;
    const request = vi.fn<Parameters<typeof createBindingRequest>[0]["transport"]>(async (path, init) => {
      switch (path) {
        case "/api/cron/for-computer": return json([]);
        case "/api/bot-routines?originVersion=1": return json({ items: [routine], pending: [], nextCursor: null }, { headers: { "x-matrix-schedule-control": "routine-v1" } });
        case `/api/bot-routines/${ROUTINE_ID}?originVersion=1`: return json({ routine: active ? routine : { ...routine, status: "paused", revision: 4 }, history: [fire] });
        case `/api/bot-routines/${ROUTINE_ID}/control-for-computer`:
          expect(init.headers[CHAT_EXPECTED_TARGET_HEADER]).toBe(encodeChatExpectedTargetHeader({ ownerId: "owner", machineId: "machine-owned-laptop", runtimeSlot: "owned-laptop" }));
          expect(JSON.parse(init.body!)).toEqual({ status: "paused", baseRevision: 3 });
          active = false;
          return json({ routineId: ROUTINE_ID, status: "paused", revision: 4 });
        default: return json({}, { status: 404 });
      }
    });
    const { binding, lifetime } = boundComputer("owned-laptop", 1, request);
    const store = createComputerBindingStore({ status: "bound", binding });
    const host: StudioHost = { openTab: vi.fn(), openSettings: vi.fn() };
    unregister = register(host, store);
    const ref: StudioTabRef = { kind: "builtin", computerId: binding.computerId, path: "__schedules__" };
    const rail = railItems.get("schedules")!;
    expect(rail.flag).toBe("studio_v2_schedules");
    rail.onSelect?.();
    studioCommands.get("schedules.open")?.run();
    expect(host.openTab).toHaveBeenNthCalledWith(1, ref, { title: "Schedules" });
    expect(host.openTab).toHaveBeenNthCalledWith(2, ref, { title: "Schedules" });
    expect(railItems.get("tasks")).toBeUndefined();
    expect(studioCommands.get("tasks.open")).toBeUndefined();
    expect(createActions.get("schedules.new")).toBeUndefined();
    expect(resolveTabSurface(ref)).toMatchObject({ railId: "schedules", page: true });

    const Surface = resolveTabSurface(ref)!.component;
    render(<ComputerBindingContext.Provider value={store}><Surface tabId="schedule-tab" tabRef={ref} active /></ComputerBindingContext.Provider>);
    const row = await screen.findByRole("row", { name: routine.proposal.name });
    expect(screen.queryByRole("button", { name: "New schedule" })).not.toBeInTheDocument();
    fireEvent.click(within(row).getByRole("switch"));
    await waitFor(() => expect(request).toHaveBeenCalledWith(`/api/bot-routines/${ROUTINE_ID}/control-for-computer`, expect.objectContaining({ method: "POST" })));
    await within(row).findByText("Paused");
    request.mockClear();
    fireEvent.keyDown(within(row).getByRole("button", { name: `More actions for ${routine.proposal.name}` }), { key: "Enter" });
    fireEvent.click(await screen.findByRole("menuitem", { name: "Show runs" }));
    const detail = await screen.findByRole("region", { name: `Runs for ${routine.proposal.name}` });
    const run = await within(detail).findByRole("row", { name: /^Laptop release audit/ });
    fireEvent.click(within(run).getByRole("button", { name: "Open" }));
    expect(host.openTab).toHaveBeenLastCalledWith({ kind: "chat", computerId: binding.computerId, chatId: "chat_laptop" }, { title: routine.proposal.name });
    expect(request).toHaveBeenCalledWith(`/api/bot-routines/${ROUTINE_ID}?originVersion=1`, expect.objectContaining({ method: "GET" }));

    act(() => {
      lifetime.abort();
      slots.value = "primary";
      const main = boundComputer("primary", 2, vi.fn());
      store.set({ status: "bound", binding: main.binding });
    });
    expect(screen.queryByRole("row", { name: /^Laptop release audit/ })).not.toBeInTheDocument();
    expect(screen.getByText(/select this schedule’s computer/i)).toBeInTheDocument();
  });

  it("keeps controls unavailable on an older gateway or without a matching binding", async () => {
    const request = vi.fn<Parameters<typeof createBindingRequest>[0]["transport"]>(async (path) => {
      if (path === "/api/cron") return json([{ id: "legacy-cron", name: "Legacy reminder", message: "Reminder", schedule: { type: "cron", cron: "0 9 * * *" }, createdAt: "2026-12-11T09:00:00Z" }]);
      if (path === "/api/cron/for-computer") return json({}, { status: 404 });
      return json({ items: [routine], pending: [], nextCursor: null });
    });
    const { binding, lifetime } = boundComputer("owned-laptop", 1, request);
    const store = createComputerBindingStore({ status: "unbound", computerId: binding.computerId, reason: "signed_out" });
    const host: StudioHost = { openTab: vi.fn(), openSettings: vi.fn() };
    unregister = register(host, store);
    const ref: StudioTabRef = { kind: "builtin", computerId: binding.computerId, path: "__schedules__" };
    const Surface = resolveTabSurface(ref)!.component;
    const back = vi.fn();
    render(<ComputerBindingContext.Provider value={store}><Surface tabId="schedule-tab" tabRef={ref} active onBack={back} /></ComputerBindingContext.Provider>);
    expect(screen.getByText(/connect this computer/i)).toBeInTheDocument();
    expect(request).not.toHaveBeenCalled();
    act(() => store.set({ status: "bound", binding }));
    expect(await screen.findByRole("switch", { name: routine.proposal.name })).toBeDisabled();
    expect(screen.queryByRole("switch", { name: "Legacy reminder" })).not.toBeInTheDocument();
    expect(request).not.toHaveBeenCalledWith("/api/cron", expect.anything());
    expect(request.mock.calls.every(([, init]) => init.method === "GET")).toBe(true);
    fireEvent.click(screen.getByRole("button", { name: "Back to app" }));
    expect(back).toHaveBeenCalledOnce();
    lifetime.abort();
  });

  it("discards a late list from the previous authenticated generation of the same computer", async () => {
    let reply: ((response: Response) => void) | undefined;
    const oldRequest = vi.fn<Parameters<typeof createBindingRequest>[0]["transport"]>((path) => path === "/api/cron/for-computer"
      ? Promise.resolve(json([])) : new Promise((resolve) => { reply = resolve; }));
    const old = boundComputer("owned-laptop", 1, oldRequest);
    const replacement = boundComputer("owned-laptop", 2, async (path) => path === "/api/cron/for-computer" ? json([])
      : json({ items: [{ ...routine, proposal: { ...routine.proposal, name: "Current account schedule" } }], pending: [], nextCursor: null }));
    const store = createComputerBindingStore({ status: "bound", binding: old.binding });
    unregister = register({ openTab: vi.fn(), openSettings: vi.fn() }, store);
    const ref: StudioTabRef = { kind: "builtin", computerId: old.binding.computerId, path: "__schedules__" };
    const Surface = resolveTabSurface(ref)!.component;
    render(<ComputerBindingContext.Provider value={store}><Surface tabId="schedule-tab" tabRef={ref} active /></ComputerBindingContext.Provider>);
    await waitFor(() => expect(reply).toBeTypeOf("function"));
    act(() => { old.lifetime.abort(); store.set({ status: "bound", binding: replacement.binding }); });
    await screen.findByRole("row", { name: "Current account schedule" });
    await act(async () => { reply?.(json({ items: [routine], pending: [], nextCursor: null })); });
    expect(screen.queryByRole("row", { name: routine.proposal.name })).not.toBeInTheDocument();
    expect(screen.getByRole("row", { name: "Current account schedule" })).toBeVisible();
    replacement.lifetime.abort();
  });

  it.each(["list", "history", "Open"])("retires the %s when the machine behind the same slot is replaced", async (phase) => {
    let replaced = phase === "list";
    const oldJob = { id: "daily", name: "Original schedule", message: "Read status", schedule: { type: "cron", cron: "0 9 * * *" }, createdAt: "2026-12-11T09:00:00Z" };
    const swappedJob = { ...oldJob, name: "Replacement schedule" };
    const request = vi.fn<Parameters<typeof createBindingRequest>[0]["transport"]>(async (path, init) => {
      if (path.startsWith("/api/bot-routines")) return json({ items: [], pending: [], nextCursor: null });
      if (path.endsWith("for-computer") && replaced && init.headers[CHAT_EXPECTED_TARGET_HEADER]) return json({}, { status: 409 });
      if (path.includes("/runs")) return json({ runs: [{ runId: "cr_1", scheduleId: "daily", startedAt: "2026-12-11T09:00:00Z", durationMs: 2000,
        status: "succeeded", summary: replaced ? "Replacement run" : "Verified run", exitCode: null, open: "chat", chatId: "chat_report" }] });
      return json([replaced ? swappedJob : oldJob]);
    });
    const { binding, lifetime } = boundComputer("owned-laptop", 1, request);
    const store = createComputerBindingStore({ status: "bound", binding });
    const host: StudioHost = { openTab: vi.fn(), openSettings: vi.fn() };
    unregister = register(host, store);
    const ref: StudioTabRef = { kind: "builtin", computerId: binding.computerId, path: "__schedules__" };
    const Surface = resolveTabSurface(ref)!.component;
    render(<ComputerBindingContext.Provider value={store}><Surface tabId="schedule-tab" tabRef={ref} active /></ComputerBindingContext.Provider>);
    if (phase !== "list") {
      const row = await screen.findByRole("row", { name: oldJob.name });
      replaced = phase === "history";
      fireEvent.keyDown(within(row).getByRole("button", { name: `More actions for ${oldJob.name}` }), { key: "Enter" });
      fireEvent.click(await screen.findByRole("menuitem", { name: "Show runs" }));
      if (phase === "Open") {
        const open = await screen.findByRole("button", { name: "Open", exact: true });
        replaced = true;
        fireEvent.click(open);
      }
    }
    expect(await screen.findByText(/computer connection changed/i)).toBeVisible();
    const expectedTarget = encodeChatExpectedTargetHeader(binding.target);
    expect(request).toHaveBeenCalledWith(phase === "list" ? "/api/cron/for-computer" : "/api/cron/daily/runs-for-computer",
      expect.objectContaining({ method: "GET", headers: expect.objectContaining({ [CHAT_EXPECTED_TARGET_HEADER]: expectedTarget }) }));
    expect(screen.queryByText("Replacement run")).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Open", exact: true })).not.toBeInTheDocument();
    expect(screen.queryByRole("row", { name: swappedJob.name })).not.toBeInTheDocument();
    expect(host.openTab).not.toHaveBeenCalled();
    lifetime.abort();
  });

  it("refreshes the selected schedule’s exact history while keeping focus on Refresh", async () => {
    let updated = false;
    const historyPath = "/api/cron/daily/runs-for-computer";
    const request = vi.fn<Parameters<typeof createBindingRequest>[0]["transport"]>(async (path) => {
      if (path === historyPath) return json({ runs: [{ runId: "cr_1", scheduleId: "daily", startedAt: "2026-12-11T09:00:00Z",
        durationMs: 2000, status: "succeeded", summary: updated ? "Fresh run" : "Initial run", exitCode: null, open: "chat", chatId: null }] });
      if (path === "/api/cron/for-computer") return json([{ id: "daily", name: "Daily check", message: "Read status",
        schedule: { type: "cron", cron: "0 9 * * *" }, createdAt: "2026-12-11T09:00:00Z" }]);
      return json({ items: [], pending: [], nextCursor: null });
    });
    const { binding, lifetime } = boundComputer("owned-laptop", 1, request);
    const store = createComputerBindingStore({ status: "bound", binding });
    unregister = register({ openTab: vi.fn(), openSettings: vi.fn() }, store);
    const ref: StudioTabRef = { kind: "builtin", computerId: binding.computerId, path: "__schedules__" };
    const Surface = resolveTabSurface(ref)!.component;
    render(<ComputerBindingContext.Provider value={store}><Surface tabId="schedule-tab" tabRef={ref} active /></ComputerBindingContext.Provider>);
    fireEvent.keyDown(await screen.findByRole("button", { name: "More actions for Daily check" }), { key: "Enter" });
    fireEvent.click(await screen.findByRole("menuitem", { name: "Show runs" }));
    const detail = await screen.findByRole("region", { name: "Runs for Daily check" });
    expect(await within(detail).findByText("Initial run")).toBeVisible();
    updated = true;
    const refresh = screen.getByRole("button", { name: "Refresh" });
    refresh.focus();
    fireEvent.click(refresh);
    expect(await within(detail).findByText("Fresh run")).toBeVisible();
    expect(request.mock.calls.filter(([path]) => path === historyPath)).toHaveLength(2);
    expect(refresh).toHaveFocus();
    lifetime.abort();
  });

  it.each(["Back", "unmount"])("drops a pending cron Open after %s and allows a fresh Open on the same binding", async (exit) => {
    let holdOpen = false;
    let completeOpen: ((response: Response) => void) | undefined;
    let heldSignal: AbortSignal | undefined;
    const historyPath = "/api/cron/daily/runs-for-computer";
    const run = { runId: "cr_1", scheduleId: "daily", startedAt: "2026-12-11T09:00:00Z", durationMs: 2000,
      status: "succeeded", summary: "Verified run", exitCode: null, open: "chat", chatId: "chat_report" };
    const request = vi.fn<Parameters<typeof createBindingRequest>[0]["transport"]>(async (path, init) => {
      if (path === historyPath) {
        if (!holdOpen) return json({ runs: [run] });
        heldSignal = init.signal;
        return new Promise((resolve) => { completeOpen = resolve; });
      }
      if (path === "/api/cron/for-computer") return json([{ id: "daily", name: "Daily check", message: "Read status",
        schedule: { type: "cron", cron: "0 9 * * *" }, createdAt: "2026-12-11T09:00:00Z" }]);
      return json({ items: [], pending: [], nextCursor: null });
    });
    const { binding, lifetime } = boundComputer("owned-laptop", 1, request);
    const store = createComputerBindingStore({ status: "bound", binding });
    const host: StudioHost = { openTab: vi.fn(), openSettings: vi.fn() };
    unregister = register(host, store);
    const ref: StudioTabRef = { kind: "builtin", computerId: binding.computerId, path: "__schedules__" };
    const Surface = resolveTabSurface(ref)!.component;
    const pane = (onBack: () => void) => <ComputerBindingContext.Provider value={store}>
      <Surface tabId="schedule-tab" tabRef={ref} active onBack={onBack} />
    </ComputerBindingContext.Provider>;
    const openHistory = async () => {
      fireEvent.keyDown(await screen.findByRole("button", { name: "More actions for Daily check" }), { key: "Enter" });
      fireEvent.click(await screen.findByRole("menuitem", { name: "Show runs" }));
      return screen.findByRole("button", { name: "Open", exact: true });
    };
    const back = vi.fn();
    const first = render(pane(back));
    const open = await openHistory();
    holdOpen = true;
    fireEvent.click(open);
    await waitFor(() => expect(completeOpen).toBeTypeOf("function"));
    if (exit === "Back") {
      fireEvent.click(screen.getByRole("button", { name: "Back to app" }));
      expect(back).toHaveBeenCalledOnce();
    } else first.unmount();
    await act(async () => { completeOpen?.(json({ runs: [run] })); });
    expect(lifetime.signal.aborted).toBe(false);
    expect(host.openTab).not.toHaveBeenCalled();
    expect(heldSignal?.aborted).toBe(true);
    if (exit === "Back") first.unmount();

    holdOpen = false;
    render(pane(vi.fn()));
    fireEvent.click(await openHistory());
    await waitFor(() => expect(host.openTab).toHaveBeenCalledExactlyOnceWith(
      { kind: "chat", computerId: binding.computerId, chatId: run.chatId }, { title: "Daily check" }));
    lifetime.abort();
  });
});

it("routes Web rail and palette to the selected non-document binding and keeps Chat local", async () => {
  slots.value = "primary";
  const document = boundComputer("primary", 1, vi.fn());
  const remote = boundComputer("owned-laptop", 2, vi.fn(async (path) => {
    if (path === "/api/bot-routines?originVersion=1") return json({ items: [routine], pending: [], nextCursor: null });
    if (path === `/api/bot-routines/${ROUTINE_ID}?originVersion=1`) return json({ routine, history: [fire] });
    return json([]);
  }));
  explicit.factory = vi.fn(async (_slot, signal) => {
    signal.addEventListener("abort", () => remote.lifetime.abort(), { once: true });
    return remote.binding;
  });
  const store = createComputerBindingStore({ status: "bound", binding: document.binding });
  const unselect = bindWebSchedulesComputer(remote.binding.computerId, store);
  const host: StudioHost = { openTab: vi.fn(), openSettings: vi.fn() };
  unregister = registerSchedulesWebStudio(host);
  try {
    railItems.get("schedules")?.onSelect?.();
    studioCommands.get("schedules.open")?.run();
    const ref: StudioTabRef = { kind: "builtin", path: "__schedules__", computerId: remote.binding.computerId };
    expect(host.openTab).toHaveBeenNthCalledWith(1, ref, { title: "Schedules" });
    expect(host.openTab).toHaveBeenNthCalledWith(2, ref, { title: "Schedules" });
    const Surface = resolveTabSurface(ref)!.component;
    render(<ComputerBindingContext.Provider value={store}><Surface tabId="remote" tabRef={ref} active /></ComputerBindingContext.Provider>);
    expect(explicit.factory).toHaveBeenCalledWith("owned-laptop", expect.any(AbortSignal));
    const row = await screen.findByRole("row", { name: routine.proposal.name });
    fireEvent.keyDown(within(row).getByRole("button", { name: /more actions/i }), { key: "Enter" });
    fireEvent.click(await screen.findByRole("menuitem", { name: "Show runs" }));
    const detail = await screen.findByRole("region", { name: `Runs for ${routine.proposal.name}` });
    await within(detail).findByRole("row");
    expect(within(detail).queryByRole("button", { name: "Open" })).not.toBeInTheDocument();
    expect(host.openTab).toHaveBeenCalledTimes(2);
  } finally { unselect(); }
});

it("retains the selected Electron computer even when it differs from the connected runtime", () => {
  const unselect = bindDesktopSchedulesComputer("computer:another");
  const host: StudioHost = { openTab: vi.fn(), openSettings: vi.fn() };
  unregister = registerSchedulesDesktopStudio(host);
  try {
    railItems.get("schedules")?.onSelect?.();
    studioCommands.get("schedules.open")?.run();
    expect(host.openTab).toHaveBeenCalledTimes(2);
    expect(host.openTab).toHaveBeenLastCalledWith({ kind: "builtin", path: "__schedules__", computerId: "computer:another" }, { title: "Schedules" });
  } finally { unselect(); }
});
