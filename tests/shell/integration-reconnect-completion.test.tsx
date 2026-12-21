// @vitest-environment jsdom
import React from "react";
import { matrixOAuthAuthorizePath } from "@matrix-os/contracts";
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
  let launched = false;
  const fetchMock = vi.fn(async (input: RequestInfo | URL) => {
    const url = String(input);
    if (url.endsWith("/connect")) launched = true;
    const body = url.endsWith("/available") ? [{ id: "gmail", name: "Gmail", category: "google", authType: "oauth" }]
      : url.endsWith("/connection-options") ? { methods: ["matrix", "pipedream"], defaultMethod: "matrix" }
      : url.endsWith("/connect") ? { url: "https://app.matrix-os.com/auth/gmail?state=" + "a".repeat(43) }
      : url.endsWith("/sync") ? { synced: 0, services: [after] } : [launched ? after : before];
    return { ok: true, status: 200, json: async () => body };
  });
  vi.stubGlobal("fetch", fetchMock);
  vi.spyOn(window, "open").mockReturnValue({ location: { href: "about:blank" }, close: vi.fn() } as unknown as Window);
  render(<IntegrationsSection />);
  fireEvent.click(await screen.findByRole("button", { name: "Add another Gmail account" }));
  fireEvent.click(await screen.findByRole("button", { name: "Connect with Matrix (internal preview)" }));
  await waitFor(() => expect(poll).toBeTypeOf("function"));
  expect((screen.getByRole("button", { name: "Add another Gmail account" }) as HTMLButtonElement).disabled).toBe(true);
  await act(async () => poll());
  expect(fetchMock.mock.calls.some(([url]) => String(url).endsWith("/sync"))).toBe(false);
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
  expect(screen.queryByRole("button", { name: "Stop waiting" })).toBeNull();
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
it("keeps a successful disconnect authoritative while the same service's reauthorization poll is in flight", async () => {
  let poll!: () => Promise<void>;
  let resolveInventory!: (value: Response) => void;
  const delayed = new Promise<Response>(resolve => { resolveInventory = resolve; });
  const interval = globalThis.setInterval;
  vi.spyOn(globalThis, "setInterval").mockImplementation((callback, delay, ...args) => {
    if (delay === 2_000) poll = callback as () => Promise<void>;
    return interval(callback, delay, ...args);
  });
  const available = [
    { id: 'gmail', name: 'Gmail', category: 'google', authType: 'oauth' },
    { id: 'google_drive', name: 'Google Drive', category: 'files', authType: 'oauth' },
  ];
  let started = false;
  const fetcher = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const path = new URL(String(input)).pathname;
    if (path.endsWith('/available')) return Response.json(available);
    if (path.endsWith('/connection-options')) return Response.json({ methods: ['matrix', 'pipedream'], defaultMethod: 'matrix' });
    if (path.endsWith('/connect')) {
      started = true;
      return Response.json({ service: 'gmail', url: 'https://app.matrix-os.com/auth/gmail?state=' + 'a'.repeat(43) });
    }
    if (path.endsWith('/work') && init?.method === 'DELETE') return Response.json({ ok: true });
    return started ? delayed : Response.json([account]);
  });
  vi.stubGlobal("fetch", fetcher);
  vi.spyOn(window, "open").mockReturnValue({ location: { href: "about:blank" }, close: vi.fn() } as unknown as Window);
  render(<IntegrationsSection />);
  fireEvent.click(await screen.findByRole("button", { name: "Add another Gmail account" }));
  fireEvent.click(await screen.findByRole("button", { name: "Connect with Matrix (internal preview)" }));
  await waitFor(() => expect(poll).toBeTypeOf("function"));
  const pending = poll();
  fireEvent.click(screen.getByRole("button", { name: "Disconnect" }));
  fireEvent.click(screen.getByRole("button", { name: "Confirm" }));
  await waitFor(() => expect(screen.queryByRole("button", { name: "Disconnect" })).toBeNull());
  await act(async () => {
    resolveInventory(Response.json([{ ...account, connected_at: '2026-11-01T00:00:00.000Z' }]));
    await pending;
  });
  expect(screen.queryByRole("button", { name: "Disconnect" })).toBeNull();
  expect((screen.getByRole("button", { name: "Connect Google Drive" }) as HTMLButtonElement).disabled).toBe(false);
});

// The provider can close without calling the gateway, leaving the original connection unchanged.
it.each([
  "google_calendar", "google_sheets", "google_docs", "google_drive", "google_contacts", "google_slides",
  "gmail", "linear", "slack", "github", "discord",
])("stops waiting for Matrix %s without dropping the saved account or completing the next attempt", async service => {
  const current = { ...account, service };
  const renewed = { ...current, connected_at: "2026-11-01T00:00:00.000Z" };
  const polls: Array<() => Promise<void>> = [];
  const interval = globalThis.setInterval;
  vi.spyOn(globalThis, "setInterval").mockImplementation((callback, delay, ...args) => {
    if (delay === 2_000) polls.push(callback as () => Promise<void>);
    return interval(callback, delay, ...args);
  });
  let finish!: (result: Response) => void;
  const delayed = new Promise<Response>(resolve => { finish = resolve; });
  let starts = 0;
  const fetcher = vi.fn(async (input: RequestInfo | URL, _options?: RequestInit) => {
    const path = new URL(String(input)).pathname;
    if (path.endsWith("/available")) return Response.json([{ id: service, name: "Lab", category: "productivity", authType: "oauth" }]);
    if (path.endsWith("/connection-options")) return Response.json({ methods: ["matrix", "pipedream"], defaultMethod: "matrix" });
    if (path.endsWith("/connect")) {
      const url = "https://app.matrix-os.com" + matrixOAuthAuthorizePath(service) + "?state=" + String(++starts).repeat(43);
      return Response.json({ service, url });
    }
    if (path.endsWith("/api/integrations") && starts === 1) return delayed;
    return Response.json([starts ? renewed : current]);
  });
  vi.stubGlobal("fetch", fetcher);
  vi.spyOn(window, "open").mockReturnValue({ location: { href: "about:blank" }, close: vi.fn() } as unknown as Window);
  render(<IntegrationsSection />);
  const add = () => screen.getByRole<HTMLButtonElement>("button", { name: "Add another Lab account" });
  const start = async () => {
    fireEvent.click(await screen.findByRole("button", { name: "Add another Lab account" }));
    if (service === "gmail") fireEvent.click(await screen.findByRole("button", { name: "Connect with Matrix (internal preview)" }));
  };
  await start();
  await waitFor(() => expect(polls).toHaveLength(1));
  const earlier = polls[0]();
  expect(add().disabled).toBe(true);
  expect(fetcher).toHaveBeenLastCalledWith("https://gateway.test/api/integrations", expect.objectContaining({ method: "GET" }));
  const requests = fetcher.mock.calls.length;
  fireEvent.click(screen.getByRole("button", { name: "Stop waiting" }));
  expect(fetcher).toHaveBeenCalledTimes(requests);
  expect(add().disabled).toBe(false);
  await start();
  await waitFor(() => expect(polls).toHaveLength(2));
  await act(async () => { finish(Response.json([renewed])); await earlier; });
  expect(add().disabled).toBe(true);
  await act(async () => polls[1]());
  expect(add().disabled).toBe(false);
  expect(screen.queryByRole("button", { name: "Stop waiting" })).toBeNull();
});
