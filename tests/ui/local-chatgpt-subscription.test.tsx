// @vitest-environment jsdom
import React from "react";
import { afterEach, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import "@testing-library/jest-dom/vitest";
import { LocalChatgptSubscription } from "../../packages/ui/src/agents-providers/LocalChatgptSubscription.js";
import type { LocalChatgptPlanClient, LocalChatgptPlanStatus } from "../../packages/ui/src/agents-providers/local-chatgpt-plan-client.js";
import { YourSubscriptions } from "../../packages/ui/src/agents-providers/YourSubscriptions.js";
afterEach(cleanup);
const disconnected: LocalChatgptPlanStatus = { state: "disconnected", scope: "this_device", models: [], grant: { revision: 0, enabled: false, background: false }, bridgeConnected: false, revocation: "none" };
const connected: LocalChatgptPlanStatus = { ...disconnected, state: "connected", account: { id: "selected-account", label: "Owner account" }, models: [{ id: "gpt-owner", displayName: "Owner GPT" }], grant: { revision: 1, enabled: true, background: false }, bridgeConnected: true };
function client(value = disconnected): LocalChatgptPlanClient {
  return { status: vi.fn().mockResolvedValue(value), connect: vi.fn().mockResolvedValue(connected), cancel: vi.fn().mockResolvedValue(disconnected), disconnect: vi.fn().mockResolvedValue(disconnected), refreshModels: vi.fn().mockResolvedValue(connected), setGrant: vi.fn().mockResolvedValue({ ...connected, grant: { revision: 1, enabled: true, background: false } }) };
}
it("shows only the personal ChatGPT card in Matrix AI without a Claude subscription or task consent entry", async () => {
  render(<YourSubscriptions snapshot={{ access: { mode: "writable" }, harnesses: [] } as never} capabilities={[]} client={undefined} localChatgptClient={client()} operationIds={{}} workflowStatus={{}} forbidden={false} disabled={false} onOpen={vi.fn()} onRefresh={vi.fn()}/>);
  await waitFor(() => expect(screen.getByRole("button", { name: "Continue with ChatGPT" })).toBeEnabled());
  const subscriptions = screen.getByRole("region", { name: "Your subscriptions" });
  expect(within(subscriptions).getAllByRole("article")).toHaveLength(1);
  expect(within(subscriptions).getByRole("article", { name: "ChatGPT subscription" })).toBeVisible();
  expect(within(subscriptions).queryByText(/Claude/)).toBeNull();
  expect(within(subscriptions).queryByRole("region", { name: "Claude Code rabbit permissions" })).toBeNull();
  expect(within(subscriptions).queryByRole("checkbox")).toBeNull();
});
it("does not advertise a login action in unsupported Web or Canvas surfaces", () => {
  render(<LocalChatgptSubscription disabled={false} readOnly={false} onChanged={vi.fn()}/>);
  expect(screen.queryByRole("button", { name: "Continue with ChatGPT" })).toBeNull();
  expect(screen.getByText(/Available in Electron Desktop/)).toBeVisible();
});
it("connecting authorizes interactive Bots without extra checkbox or grant controls", async () => {
  const native = client(); const changed = vi.fn();
  render(<LocalChatgptSubscription client={native} disabled={false} readOnly={false} onChanged={changed}/>);
  await waitFor(() => expect(screen.getByRole("button", { name: "Continue with ChatGPT" })).toBeEnabled());
  expect(screen.queryByRole("checkbox")).toBeNull();
  fireEvent.click(screen.getByRole("button", { name: "Continue with ChatGPT" }));
  await screen.findByText("Owner account");
  expect(native.connect).toHaveBeenCalledWith({ purpose: "personal_local" }, expect.any(AbortSignal));
  expect(native.setGrant).not.toHaveBeenCalled();
  expect(screen.queryByRole("button", { name: "Use for rabbits" })).toBeNull();
  expect(screen.queryByRole("button", { name: "Stop rabbit use" })).toBeNull();
  expect(screen.getByText("Available for chats and interactive rabbits on this computer.")).toBeVisible();
  expect(changed).toHaveBeenCalledTimes(1);
});
it("offers explicit reconnect for an existing disabled account without changing grants on read", async () => {
  const native = client({ ...connected, grant: { revision: 3, enabled: false, background: false } });
  render(<LocalChatgptSubscription client={native} disabled={false} readOnly={false} onChanged={vi.fn()}/>);
  await screen.findByText("Owner account");
  expect(native.connect).not.toHaveBeenCalled(); expect(native.setGrant).not.toHaveBeenCalled();
  expect(screen.queryByRole("checkbox")).toBeNull();
  fireEvent.click(screen.getByRole("button", { name: "Reconnect ChatGPT" }));
  await waitFor(() => expect(native.connect).toHaveBeenCalledWith({ purpose: "personal_local" }, expect.any(AbortSignal)));
  expect(await screen.findByText("Available for chats and interactive rabbits on this computer.")).toBeVisible();
  expect(native.setGrant).not.toHaveBeenCalled();
});
it("keeps failed reconnect visibly disabled and leaves read-only accounts untouched", async () => {
  const disabled = { ...connected, grant: { revision: 3, enabled: false, background: false } };
  const native = client(disabled); vi.mocked(native.connect).mockRejectedValue(new Error("private upstream detail"));
  const view = render(<LocalChatgptSubscription client={native} disabled={false} readOnly={false} onChanged={vi.fn()}/>);
  await screen.findByText("Owner account");
  fireEvent.click(screen.getByRole("button", { name: "Reconnect ChatGPT" }));
  expect(await screen.findByRole("alert")).toHaveTextContent("Couldn’t update the ChatGPT connection");
  expect(screen.queryByText("Available for chats and interactive rabbits on this computer.")).toBeNull();
  expect(screen.queryByText(/private upstream/)).toBeNull();
  view.rerender(<LocalChatgptSubscription client={native} disabled={false} readOnly={true} onChanged={vi.fn()}/>);
  expect(screen.queryByRole("button", { name: "Reconnect ChatGPT" })).toBeNull();
  expect(native.connect).toHaveBeenCalledTimes(1); expect(native.setGrant).not.toHaveBeenCalled();
});
it("does not claim availability while disconnected from the selected Computer", async () => {
  render(<LocalChatgptSubscription client={client({ ...connected, bridgeConnected: false })} disabled={false} readOnly={false} onChanged={vi.fn()}/>);
  await screen.findByText("Owner account");
  expect(screen.queryByRole("checkbox")).toBeNull();
  expect(screen.queryByText("Available for chats and interactive rabbits on this computer.")).toBeNull();
});
it("preserves the connected account and safe error after a failed disconnect", async () => {
  const native = client(connected); vi.mocked(native.disconnect).mockRejectedValue(new Error("private secret error"));
  render(<LocalChatgptSubscription client={native} disabled={false} readOnly={false} onChanged={vi.fn()}/>);
  await screen.findByText("Owner account"); fireEvent.click(screen.getByRole("button", { name: "Disconnect ChatGPT" }));
  expect(await screen.findByRole("alert")).toHaveTextContent("Couldn’t update the ChatGPT connection");
  expect(screen.getByText("Owner account")).toBeVisible();
  expect(screen.queryByText(/private secret/)).toBeNull();
});
it("fences late receipt and consent on owner or Computer replacement", async () => {
  let settle!: (value: LocalChatgptPlanStatus) => void;
  const old = client(); vi.mocked(old.connect).mockImplementation(() => new Promise(resolve => { settle = resolve; }));
  const changed = vi.fn(); const props = { disabled: false, readOnly: false, onChanged: changed };
  const view = render(<LocalChatgptSubscription {...props} client={old}/>);
  await waitFor(() => expect(screen.getByRole("button", { name: "Continue with ChatGPT" })).toBeEnabled());
  fireEvent.click(screen.getByRole("button", { name: "Continue with ChatGPT" }));
  view.rerender(<LocalChatgptSubscription {...props} client={client()}/>);
  await act(async () => settle(connected));
  expect(screen.queryByText("Owner account")).toBeNull(); expect(changed).not.toHaveBeenCalled();
  expect(screen.queryByRole("checkbox")).toBeNull();
});
it("reports unconfirmed provider revocation without pretending sign-out completed", async () => {
  render(<LocalChatgptSubscription client={client({ ...disconnected, revocation: "unconfirmed" })} disabled={false} readOnly={false} onChanged={vi.fn()}/>);
  expect(await screen.findByText(/Provider sign-out could not be confirmed/)).toBeVisible();
});
it("polls asynchronous local login until default interactive Bot connection is ready", async () => {
  const native = client(), changed = vi.fn();
  vi.mocked(native.connect).mockResolvedValue({ ...disconnected, state: "connecting" });
  render(<LocalChatgptSubscription client={native} disabled={false} readOnly={false} onChanged={changed}/>);
  await waitFor(() => expect(screen.getByRole("button", { name: "Continue with ChatGPT" })).toBeEnabled());
  expect(native.status).toHaveBeenCalledTimes(1);
  vi.mocked(native.status).mockResolvedValueOnce({ ...connected, bridgeConnected: false }).mockResolvedValue(connected);
  vi.useFakeTimers();
  try {
    await act(async () => fireEvent.click(screen.getByRole("button", { name: "Continue with ChatGPT" })));
    expect(screen.getByRole("button", { name: "Cancel ChatGPT connection" })).toBeEnabled();
    await act(async () => vi.advanceTimersByTimeAsync(1500));
    expect(screen.queryByText("Available for chats and interactive rabbits on this computer.")).toBeNull();
    await act(async () => vi.advanceTimersByTimeAsync(1500));
    expect(screen.getByText("Available for chats and interactive rabbits on this computer.")).toBeVisible();
    expect(screen.getByText("Approve schedules in Chat. No Settings switch is required.")).toBeVisible();
    expect(screen.queryByRole("checkbox")).toBeNull();
    expect(native.setGrant).not.toHaveBeenCalled();
    expect(changed).toHaveBeenCalledTimes(2);
  } finally { vi.useRealTimers(); }
});
it("lets cancellation fence a late native login receipt", async () => {
  const native = client(), changed = vi.fn();
  let settleStatus!: (value: LocalChatgptPlanStatus) => void;
  let settle!: (value: LocalChatgptPlanStatus) => void;
  vi.mocked(native.status).mockImplementationOnce(() => new Promise(resolve => { settleStatus = resolve; }));
  vi.mocked(native.connect).mockImplementation(() => new Promise(resolve => { settle = resolve; }));
  render(<LocalChatgptSubscription client={native} disabled={false} readOnly={false} onChanged={changed}/>);
  expect(screen.getByText("Checking connection…")).toBeVisible();
  expect(screen.getByRole("button", { name: "Continue with ChatGPT" })).toBeDisabled();
  expect(native.connect).not.toHaveBeenCalled();
  await act(async () => settleStatus(disconnected));
  await waitFor(() => expect(screen.getByRole("button", { name: "Continue with ChatGPT" })).toBeEnabled());
  fireEvent.click(screen.getByRole("button", { name: "Continue with ChatGPT" }));
  const cancel = await screen.findByRole("button", { name: "Cancel ChatGPT connection" });
  expect(cancel).toBeEnabled();
  expect(native.connect).toHaveBeenCalledWith({ purpose: "personal_local" }, expect.any(AbortSignal));
  fireEvent.click(cancel);
  await waitFor(() => expect(screen.getByRole("button", { name: "Continue with ChatGPT" })).toBeEnabled());
  expect(native.cancel).toHaveBeenCalledWith(expect.any(AbortSignal));
  expect(changed).toHaveBeenCalledTimes(1);
  await act(async () => settle(connected));
  expect(screen.queryByText("Owner account")).toBeNull();
  expect(screen.queryByText("Available for chats and interactive rabbits on this computer.")).toBeNull();
  expect(screen.queryByRole("button", { name: "Cancel ChatGPT connection" })).toBeNull();
  expect(changed).toHaveBeenCalledTimes(1);
  expect(native.setGrant).not.toHaveBeenCalled();
});
it("does not claim Bot availability when a connected account loses its model catalog", async () => {
  render(<LocalChatgptSubscription client={client({ ...connected, models: [], grant: { revision: 2, enabled: true, background: false } })} disabled={false} readOnly={false} onChanged={vi.fn()}/>);
  await screen.findByText("Owner account");
  expect(screen.queryByText("Available for chats and interactive rabbits on this computer.")).toBeNull();
  expect(screen.getByText(/No subscription models are available/)).toBeVisible();
});

it("keeps a healthy connected card to account, availability and disconnect", async () => {
  render(<LocalChatgptSubscription client={client(connected)} disabled={false} readOnly={false} onChanged={vi.fn()}/>);
  await screen.findByText("Owner account");
  expect(screen.getByRole("button", { name: "Disconnect ChatGPT" })).toBeEnabled();
  expect(screen.queryByRole("button", { name: "Check connection" })).toBeNull();
  expect(screen.queryByRole("button", { name: "Check subscription models" })).toBeNull();
  expect(screen.queryByText(/Usage unavailable/)).toBeNull();
});
it("offers a model check only when a connected catalog is missing", async () => {
  const native = client({ ...connected, models: [] });
  render(<LocalChatgptSubscription client={native} disabled={false} readOnly={false} onChanged={vi.fn()}/>);
  await screen.findByText("Owner account");
  fireEvent.click(screen.getByRole("button", { name: "Check subscription models" }));
  await waitFor(() => expect(native.refreshModels).toHaveBeenCalledWith(expect.any(AbortSignal)));
  expect(await screen.findByText("Available for chats and interactive rabbits on this computer.")).toBeVisible();
  expect(screen.queryByRole("button", { name: "Check subscription models" })).toBeNull();
  expect(native.connect).not.toHaveBeenCalled(); expect(native.setGrant).not.toHaveBeenCalled();
});

it("retries an initially unavailable native status from the existing subscription check", async () => {
  const native = client();
  vi.mocked(native.status).mockRejectedValueOnce(new Error("native IPC unavailable"));
  const refresh = vi.fn();
  const { AgentsProvidersView } = await import("../../packages/ui/src/agents-providers/AgentsProvidersView.js");
  const props = { snapshot: { access: { mode: "writable" }, harnesses: [], accounts: [], accessSources: [], modelProviders: [], gatewayPolicy: null, refreshedAt: "2026-10-06T00:00:00Z" } as never,
    selectedHarnessId: null, localChatgptClient: native, onSelectHarness: vi.fn(), onRefresh: refresh,
    onMutate: vi.fn(), onOpenTerminal: vi.fn(), onOpenBrowser: vi.fn(), onAddCredit: vi.fn() };
  render(<AgentsProvidersView {...props}/>);
  await screen.findByRole("alert");
  expect(screen.getByRole("button", { name: "Continue with ChatGPT" })).toBeDisabled();
  fireEvent.click(screen.getByRole("button", { name: "Check subscription connections" }));
  await waitFor(() => expect(screen.getByRole("button", { name: "Continue with ChatGPT" })).toBeEnabled());
  expect(native.status).toHaveBeenCalledTimes(2); expect(refresh).toHaveBeenCalledTimes(1);
  expect(screen.queryByRole("alert")).toBeNull();
  expect(native.connect).not.toHaveBeenCalled(); expect(native.setGrant).not.toHaveBeenCalled();
});

it("fences previous refresh receipts and errors on retry and client replacement", async () => {
  const native = client(), next = client();
  let oldReject!: (error: Error) => void;
  vi.mocked(native.status).mockImplementationOnce(() => new Promise((_resolve, reject) => { oldReject = reject; }));
  const props = { disabled: false, readOnly: false, onChanged: vi.fn() };
  const view = render(<LocalChatgptSubscription {...props} client={native} refreshRevision={0}/>);
  view.rerender(<LocalChatgptSubscription {...props} client={native} refreshRevision={1}/>);
  await waitFor(() => expect(screen.getByRole("button", { name: "Continue with ChatGPT" })).toBeEnabled());
  expect(vi.mocked(native.status).mock.calls[0][0].aborted).toBe(true);
  await act(async () => oldReject(new Error("late native error")));
  expect(screen.queryByRole("alert")).toBeNull();
  let oldResolve!: (value: LocalChatgptPlanStatus) => void;
  vi.mocked(native.status).mockImplementationOnce(() => new Promise(resolve => { oldResolve = resolve; }));
  view.rerender(<LocalChatgptSubscription {...props} client={native} refreshRevision={2}/>);
  view.rerender(<LocalChatgptSubscription {...props} client={next} refreshRevision={2}/>);
  await act(async () => oldResolve(connected));
  expect(screen.queryByText("Owner account")).toBeNull();
  expect(screen.getByRole("button", { name: "Continue with ChatGPT" })).toBeEnabled();
  expect(next.connect).not.toHaveBeenCalled(); expect(next.setGrant).not.toHaveBeenCalled();
});

it("does not let a status retry resurrect an account after disconnect", async () => {
  const native = client(connected); let settle!: (value: LocalChatgptPlanStatus) => void;
  const props = { client: native, disabled: false, readOnly: false, onChanged: vi.fn() };
  const view = render(<LocalChatgptSubscription {...props} refreshRevision={0}/>);
  await screen.findByText("Owner account");
  vi.mocked(native.status).mockImplementationOnce(() => new Promise(resolve => { settle = resolve; }));
  view.rerender(<LocalChatgptSubscription {...props} refreshRevision={1}/>);
  fireEvent.click(screen.getByRole("button", { name: "Disconnect ChatGPT" }));
  await waitFor(() => expect(screen.getByRole("button", { name: "Continue with ChatGPT" })).toBeEnabled());
  await act(async () => settle(connected));
  expect(screen.queryByText("Owner account")).toBeNull();
  expect(screen.queryByRole("alert")).toBeNull();
});

it("keeps refresh read-only and preserves a deliberately disabled Bot grant", async () => {
  const native = client({ ...connected, grant: { revision: 3, enabled: false, background: false } });
  const props = { client: native, disabled: false, readOnly: true, onChanged: vi.fn() };
  const view = render(<LocalChatgptSubscription {...props} refreshRevision={0}/>);
  await screen.findByText("Owner account");
  view.rerender(<LocalChatgptSubscription {...props} refreshRevision={1}/>);
  await waitFor(() => expect(native.status).toHaveBeenCalledTimes(2));
  expect(screen.queryByText("Available for chats and interactive rabbits on this computer.")).toBeNull();
  expect(screen.queryByRole("button")).toBeNull();
  expect(native.connect).not.toHaveBeenCalled(); expect(native.setGrant).not.toHaveBeenCalled();
});

it("keeps an explicit connection in progress when Settings is refreshed", async () => {
  const native = client(); let settle!: (value: LocalChatgptPlanStatus) => void;
  vi.mocked(native.connect).mockImplementationOnce(() => new Promise(resolve => { settle = resolve; }));
  const changed = vi.fn();
  const props = { client: native, disabled: false, readOnly: false, onChanged: changed };
  const view = render(<LocalChatgptSubscription {...props} refreshRevision={0}/>);
  await waitFor(() => expect(screen.getByRole("button", { name: "Continue with ChatGPT" })).toBeEnabled());
  fireEvent.click(screen.getByRole("button", { name: "Continue with ChatGPT" }));
  view.rerender(<LocalChatgptSubscription {...props} refreshRevision={1}/>);
  expect(native.status).toHaveBeenCalledTimes(1);
  expect(vi.mocked(native.connect).mock.calls[0][1].aborted).toBe(false);
  await act(async () => settle(connected));
  expect(screen.getByText("Available for chats and interactive rabbits on this computer.")).toBeVisible();
  expect(changed).toHaveBeenCalledTimes(1);
  expect(native.setGrant).not.toHaveBeenCalled();
});

it("retries a failed status read without starting a sign-in or changing grants", async () => {
  const native = client();
  vi.mocked(native.status).mockRejectedValueOnce(new Error("offline"));
  render(<LocalChatgptSubscription client={native} disabled={false} readOnly onChanged={vi.fn()} />);
  await screen.findByRole("alert");
  fireEvent.click(screen.getByRole("button", {name: "Retry connection check"}));
  await screen.findByText("Not connected");
  expect(screen.queryByRole("alert")).toBeNull();
  expect(native.connect).not.toHaveBeenCalled();
  expect(native.setGrant).not.toHaveBeenCalled();
});

it("continues polling after Retry still finds a connecting device", async () => {
  const connecting: LocalChatgptPlanStatus = {...disconnected, state:"connecting"};
  const native = client(connecting);
  vi.mocked(native.status).mockResolvedValueOnce(connecting).mockRejectedValueOnce(new Error("offline"))
    .mockResolvedValueOnce(connecting).mockResolvedValue(connected);
  vi.useFakeTimers();
  try {
    await act(async () => { render(<LocalChatgptSubscription client={native} disabled={false} readOnly={false} onChanged={vi.fn()} />); });
    await act(async () => vi.advanceTimersByTimeAsync(1500));
    await act(async () => fireEvent.click(screen.getByRole("button", {name: "Retry connection check"})));
    await act(async () => vi.advanceTimersByTimeAsync(1500));
    expect(screen.getByText("Connected on this device")).toBeVisible();
    expect(native.connect).not.toHaveBeenCalled();
  } finally { vi.useRealTimers(); }
});

it("can read a late browser sign-in after the bounded status checks end", async () => {
  const native = client({...disconnected, state: "connecting"});
  vi.useFakeTimers();
  try {
    await act(async () => { render(<LocalChatgptSubscription client={native} disabled={false} readOnly={false} onChanged={vi.fn()} />); });
    vi.setSystemTime(Date.now() + 5 * 60_000);
    await act(async () => vi.advanceTimersByTimeAsync(1500));
    vi.mocked(native.status).mockResolvedValue(connected);
    await act(async () => fireEvent.click(screen.getByRole("button", {name: "Retry connection check"})));
    expect(screen.getByText("Connected on this device")).toBeVisible();
    expect(native.connect).not.toHaveBeenCalled();
  } finally { vi.useRealTimers(); }
});
