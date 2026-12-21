// @vitest-environment jsdom
import React from "react";
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
vi.mock("@/lib/gateway", () => ({ getGatewayUrl: () => "https://gateway.test", getGatewayWs: () => "wss://gateway.test/ws" }));
vi.mock("@/lib/websocket-auth", () => ({ buildAuthenticatedWebSocketUrl: () => new Promise(() => {}) }));
import { IntegrationsSection } from "../../shell/src/components/settings/sections/IntegrationsSection.js";

const account = { id: "work", service: "gmail", account_label: "Work", account_email: "work@example.invalid", status: "active", connected_at: "2026-10-01T10:00:00.000Z" };
beforeEach(() => {
  HTMLDialogElement.prototype.showModal = vi.fn(function (this: HTMLDialogElement) { this.open = true; });
  HTMLDialogElement.prototype.close = vi.fn(function (this: HTMLDialogElement) { this.open = false; });
});
afterEach(() => { cleanup(); vi.restoreAllMocks(); vi.unstubAllGlobals(); });
it.each(["timestamp", "status"])("completes same-ID Gmail reauthorization after %s recovery", async recovery => {
  const before = recovery === "status" ? { ...account, status: "expired" } : account;
  const after = recovery === "timestamp" ? { ...account, connected_at: "2026-10-08T10:00:00.000Z" } : account;
  let poll!: () => Promise<void>;
  const setInterval = globalThis.setInterval;
  vi.spyOn(globalThis, "setInterval").mockImplementation((callback, delay, ...args) => {
    if (delay === 2_000) poll = callback as () => Promise<void>;
    return setInterval(callback, delay, ...args);
  });
  const fetchMock = vi.fn(async (input: RequestInfo | URL) => {
    const url = String(input);
    const body = url.endsWith("/available") ? [{ id: "gmail", name: "Gmail", category: "google", authType: "oauth" }]
      : url.endsWith("/connection-options") ? { methods: ["matrix", "pipedream"], defaultMethod: "matrix" }
      : url.endsWith("/connect") ? { url: "https://app.matrix-os.com/auth/gmail?state=opaque" }
      : url.endsWith("/sync") ? { synced: 0, services: [after] } : [before];
    return { ok: true, status: 200, json: async () => body };
  });
  vi.stubGlobal("fetch", fetchMock);
  vi.spyOn(window, "open").mockReturnValue({ location: { href: "about:blank" }, close: vi.fn() } as unknown as Window);
  render(<IntegrationsSection />);
  fireEvent.click(await screen.findByRole("button", { name: "Add another Gmail account" }));
  fireEvent.click(await screen.findByRole("button", { name: "Connect with Matrix (internal preview)" }));
  await waitFor(() => expect(poll).toBeTypeOf("function"));
  expect(screen.queryByRole("button", { name: "Stop waiting" })).toBeNull();
  expect((screen.getByRole("button", { name: "Add another Gmail account" }) as HTMLButtonElement).disabled).toBe(true);
  await act(async () => poll());
  expect((screen.getByRole("button", { name: "Add another Gmail account" }) as HTMLButtonElement).disabled).toBe(false);
});
it.each(['pending', 'succeeded', 'expired', 'unavailable'])('uses exact receipt status %s instead of inventory completion', async receiptState => {
  const attemptId = '123e4567-e89b-42d3-a456-426614174000';
  const current = { ...account, id: attemptId };
  let poll!: () => Promise<void>;
  const interval = globalThis.setInterval;
  vi.spyOn(globalThis, 'setInterval').mockImplementation((callback, delay, ...args) => {
    if (delay === 2_000) poll = callback as () => Promise<void>;
    return interval(callback, delay, ...args);
  });
  const fetcher = vi.fn(async (input: RequestInfo | URL) => {
    const url = String(input);
    const body = url.endsWith('/available') ? [{ id: 'gmail', name: 'Gmail', category: 'google', authType: 'oauth' }]
      : url.endsWith('/connection-options') ? { methods: ['pipedream'], defaultMethod: 'pipedream' }
      : url.endsWith('/connect') ? { url: 'https://pipedream.com/connect', service: 'gmail', attemptId }
      : url.includes('/attempts/') ? receiptState === 'unavailable' ? { error: 'unavailable' } : { status: receiptState, accountId: attemptId }
      : url.endsWith('/sync') ? { services: [{ ...current, connected_at: '2099-01-01' }] } : [current];
    return { ok: receiptState !== 'unavailable' || !url.includes('/attempts/'), status: 200, json: async () => body };
  });
  vi.stubGlobal('fetch', fetcher);
  vi.spyOn(window, 'open').mockReturnValue({ location: { href: 'about:blank' }, close: vi.fn() } as unknown as Window);
  render(<IntegrationsSection />);
  fireEvent.click(await screen.findByRole('button', { name: 'Add another Gmail account' }));
  await waitFor(() => expect(poll).toBeTypeOf('function'));
  await act(async () => poll());
  expect(fetcher).toHaveBeenCalledWith('https://gateway.test/api/integrations/gmail/pipedream/attempts/' + attemptId, expect.anything());
  expect(fetcher.mock.calls.every(([url]) => !String(url).endsWith('/sync'))).toBe(true);
  expect((screen.getByRole('button', { name: 'Add another Gmail account' }) as HTMLButtonElement).disabled).toBe(receiptState === 'pending');
  if (receiptState === 'expired' || receiptState === 'unavailable') expect(screen.getByText('Could not confirm connection. Try connecting again.')).toBeTruthy();
});
it('keeps terminal receipt failure when an older tick finishes inventory later', async () => {
  const attemptId = '123e4567-e89b-42d3-a456-426614174000';
  const current = { ...account, id: attemptId };
  let poll!: () => Promise<void>; let finishInventory!: (response: unknown) => void;
  const inventory = new Promise(resolve => { finishInventory = resolve; });
  let receipts = 0; let reads = 0;
  const interval = globalThis.setInterval;
  vi.spyOn(globalThis, 'setInterval').mockImplementation((callback, delay, ...args) => {
    if (delay === 2_000) poll = callback as () => Promise<void>;
    return interval(callback, delay, ...args);
  });
  vi.stubGlobal('fetch', vi.fn(async (input: RequestInfo | URL) => {
    const url = String(input);
    if (url.endsWith('/api/integrations') && ++reads > 1) return inventory;
    const body = url.endsWith('/available') ? [{ id: 'gmail', name: 'Gmail', category: 'google', authType: 'oauth' }]
      : url.endsWith('/connection-options') ? { methods: ['pipedream'], defaultMethod: 'pipedream' }
      : url.endsWith('/connect') ? { url: 'https://pipedream.com/connect', service: 'gmail', attemptId }
      : url.includes('/attempts/') ? ++receipts === 1 ? { status: 'succeeded', accountId: attemptId } : { status: 'failed' } : [current];
    return { ok: true, json: async () => body };
  }));
  vi.spyOn(window, 'open').mockReturnValue({ location: { href: 'about:blank' }, close: vi.fn() } as unknown as Window);
  render(<IntegrationsSection />);
  fireEvent.click(await screen.findByRole('button', { name: 'Add another Gmail account' }));
  await waitFor(() => expect(poll).toBeTypeOf('function'));
  const earlier = poll();
  await waitFor(() => expect(reads).toBe(2));
  await act(async () => poll());
  expect(screen.getByText('Could not confirm connection. Try connecting again.')).toBeTruthy();
  await act(async () => { finishInventory({ ok: true, json: async () => [{ ...current, account_label: 'Stale receipt inventory', account_email: 'stale-receipt@example.invalid' }] }); await earlier; });
  expect(screen.queryByText('stale-receipt@example.invalid')).toBeNull();
});

async function pendingOutlookReconnect(service = "microsoft_outlook") {
  const active = { ...account, id: "80c32544-5902-4c37-b2c5-a685e699a943", service, outlook_connection: "matrix", outlook_authorization_id: "6c79456c-95a8-4bef-815b-c9fab02985f3" };
  const polls: Array<() => Promise<void>> = [];
  let resolveInventory!: (value: Response) => void;
  const delayed = new Promise<Response>(resolve => { resolveInventory = resolve; });
  const interval = globalThis.setInterval;
  vi.spyOn(globalThis, "setInterval").mockImplementation((callback, delay, ...args) => {
    const timer = interval(callback, delay, ...args);
    if (delay === 2_000) {
      clearInterval(timer);
      polls.push(callback as () => Promise<void>);
    }
    return timer;
  });
  const available = [
    { id: 'microsoft_outlook', name: 'Microsoft Outlook', category: 'communication', authType: 'oauth' },
    { id: 'microsoft_outlook_calendar', name: 'Outlook Calendar', category: 'communication', authType: 'oauth' },
  ];
  let attempts = 0;
  const refreshed = { ...active, outlook_authorization_id: "2f3451bd-a98f-4156-b32b-1bf563f67f97" };
  const fetcher = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const path = new URL(String(input)).pathname;
    if (path.endsWith('/available')) return Response.json(available);
    if (path.endsWith('/connection-options')) return Response.json({ methods: ['matrix', 'pipedream'], defaultMethod: 'matrix' });
    if (path.endsWith('/connect')) {
      attempts++;
      return Response.json({ service, url: 'https://app.matrix-os.com/api/integrations/outlook/oauth/authorize?state=' + String(attempts).repeat(43) });
    }
    if (path.endsWith('/' + active.id) && init?.method === 'DELETE') return Response.json({ ok: true });
    if (attempts === 1) return delayed;
    return Response.json([attempts ? refreshed : active]);
  });
  vi.stubGlobal("fetch", fetcher);
  vi.spyOn(window, "open").mockReturnValue({ location: { href: "about:blank" }, close: vi.fn() } as unknown as Window);
  render(<IntegrationsSection />);
  fireEvent.click(await screen.findByRole("button", { name: "Reconnect Work" }));
  await waitFor(() => expect(polls).toHaveLength(1));
  const pending = polls[0]();
  const finishFirstPoll = () => act(async () => {
    resolveInventory(Response.json([refreshed]));
    await pending;
  });
  return { fetcher, polls, finishFirstPoll };
}

it.each(["microsoft_outlook", "microsoft_outlook_calendar"])(
  "lets an owner stop waiting for %s and retry without removing the account or accepting a late poll",
  async service => {
    const { fetcher, polls, finishFirstPoll } = await pendingOutlookReconnect(service);
    const retry = () => screen.getByRole<HTMLButtonElement>("button", { name: "Reconnect Work" });
    expect(retry().disabled).toBe(true);
    expect(fetcher).toHaveBeenLastCalledWith("https://gateway.test/api/integrations", expect.objectContaining({ method: "GET" }));
    const requestsBeforeStop = fetcher.mock.calls.length;
    fireEvent.click(screen.getByRole("button", { name: "Stop waiting" }));
    expect(fetcher).toHaveBeenCalledTimes(requestsBeforeStop);
    expect(retry().disabled).toBe(false);
    expect(fetcher.mock.calls.some(([, options]) => options?.method === "DELETE")).toBe(false);
    fireEvent.click(retry());
    await waitFor(() => expect(polls).toHaveLength(2));
    await finishFirstPoll();
    expect(retry().disabled).toBe(true);
    await act(async () => polls[1]());
    expect(retry().disabled).toBe(false);
    expect(screen.queryByRole("button", { name: "Stop waiting" })).toBeNull();
  },
);

it("keeps a successful disconnect authoritative while the Outlook account's reauthorization poll is in flight", async () => {
  const { finishFirstPoll } = await pendingOutlookReconnect();
  fireEvent.click(screen.getByRole("button", { name: "Disconnect" }));
  fireEvent.click(screen.getByRole("button", { name: "Confirm" }));
  await waitFor(() => expect(screen.queryByRole("button", { name: "Disconnect" })).toBeNull());
  await finishFirstPoll();
  expect(screen.queryByRole("button", { name: "Disconnect" })).toBeNull();
  expect((screen.getByRole("button", { name: "Connect Outlook Calendar" }) as HTMLButtonElement).disabled).toBe(false);
});
