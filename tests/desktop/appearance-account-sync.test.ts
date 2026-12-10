// @vitest-environment jsdom
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import type { ThemeActive } from '@matrix-os/contracts/theme-file';
import { STUDIO_V2_FLAG_NAMES } from '@matrix-os/contracts/public-api';
import { createApiClient } from '../../desktop/src/renderer/src/lib/api';
import { matrixClientFor } from '../../desktop/src/renderer/src/lib/matrix-client';
import { useAppearance } from '../../desktop/src/renderer/src/stores/appearance';
import { useConnection } from '../../desktop/src/renderer/src/stores/connection';

vi.mock('../../desktop/src/renderer/src/lib/matrix-client', () => ({ matrixClientFor: vi.fn() }));
function account(mode: ThemeActive['mode'], enabled = true) {
  const api = createApiClient({ baseUrl: 'https://test.invalid', getRuntimeSlot: () => 'main' });
  const snapshot = { themeId: 'matrix', mode, revision: 1, fellBack: false, accent: null };
  const active = vi.fn(async (): Promise<ThemeActive> => snapshot);
  const close = vi.fn();
  const subscribe = vi.fn((_operation: string, _handlers: { onEvent(event: {kind: string}): void; onLive(): void; resync(): Promise<unknown> }) => ({ close }));
  const flags = { loaded: true, get: () => enabled, subscribe: () => () => undefined };
  return { api, client: { flags, themes: { active }, subscribe }, active, subscribe, close, snapshot };
}
function select(...accounts: ReturnType<typeof account>[]) {
  vi.mocked(matrixClientFor).mockImplementation(api => {
    const selected = accounts.find(owner => owner.api === api);
    if (!selected) throw new Error('Unexpected computer');
    return selected.client as unknown as ReturnType<typeof matrixClientFor>;
  });
}

const ipc = new EventTarget();
beforeEach(async () => {
  vi.stubGlobal('operator', {
    invoke: vi.fn(async () => ({ value: { theme: 'light', themeId: 'paper' } })),
    on(name: string, handler: EventListener) {
      ipc.addEventListener(name, handler);
      return () => ipc.removeEventListener(name, handler);
    },
  });
  vi.stubGlobal('matchMedia', () => ({ matches: false }));
  await useAppearance.getState().load();
});
afterEach(() => {
  useConnection.setState({ api: null });
  window.dispatchEvent(new Event('pagehide'));
  vi.unstubAllGlobals();
});

it('paints sign-in, active events and resync without focusing or opening Settings', async () => {
  const owner = account('dark');
  select(owner);
  useConnection.setState({ api: owner.api });
  await vi.waitFor(() => expect(document.documentElement.dataset.theme).toBe('dark'));
  expect(owner.subscribe.mock.calls[0]?.[0]).toBe('themes.events');
  const stream = owner.subscribe.mock.calls[0]![1];
  stream.onEvent({ kind: 'catalog' });
  expect(owner.active).toHaveBeenCalledTimes(1);
  owner.snapshot.mode = 'light';
  stream.onEvent({ kind: 'active' });
  await vi.waitFor(() => expect(document.documentElement.dataset.theme).toBe('light'));
  owner.snapshot.mode = 'dark';
  await stream.resync();
  expect(document.documentElement.dataset.theme).toBe('dark');
  stream.onLive();
  expect(owner.active).toHaveBeenCalledTimes(4);
});

// Theming audit (t14m/Hamed: one theme in every mode): with the account theme active, editors (CodeMirror, Monaco)
// paint the account's palette, not the device's cached one. Fault: paintAccountTheme set mode but left the local
// themeId ('paper' here), so editors kept the stale palette.
it('gives editors the account theme, not the local cached palette', async () => {
  const { getThemeVariant } = await import('@matrix-os/brand/themes');
  expect(useAppearance.getState().editorVariant).toEqual(getThemeVariant('paper', 'light'));
  const owner = account('dark');
  select(owner);
  useConnection.setState({ api: owner.api });
  await vi.waitFor(() => expect(useAppearance.getState().serverTheme?.mode).toBe('dark'));
  expect(useAppearance.getState().editorVariant).toEqual(getThemeVariant('matrix', 'dark'));
});

it('drops an old computer read and disconnects its stream when the runtime changes', async () => {
  const first = account('dark'), second = account('light');
  const late = Promise.withResolvers<ThemeActive>();
  first.active.mockReturnValueOnce(late.promise);
  select(first, second);
  useConnection.setState({ api: first.api });
  await vi.waitFor(() => expect(first.active).toHaveBeenCalledOnce());
  useConnection.setState({ api: second.api });
  await vi.waitFor(() => expect(useAppearance.getState().serverTheme?.mode).toBe('light'));
  late.resolve(first.snapshot);
  await late.promise;
  expect(first.close).toHaveBeenCalledOnce();
  expect(document.documentElement.dataset.theme).toBe('light');
  useConnection.setState({ api: null });
  expect(second.close).toHaveBeenCalledOnce();
  expect(useAppearance.getState().serverTheme).toBeNull();
  expect(document.documentElement.dataset.themeId).toBe('paper');
});

it('keeps the local palette when the selected computer disables the theme API', () => {
  const owner = account('dark', false);
  select(owner);
  useConnection.setState({ api: owner.api });
  expect(owner.active).not.toHaveBeenCalled();
  expect(owner.subscribe).not.toHaveBeenCalled();
  expect(document.documentElement.dataset.themeId).toBe('paper');
});

it('retires the window palette immediately when credentials change before the selected computer is replaced', async () => {
  const first = account('dark'), second = account('dark');
  select(first, second);
  useConnection.setState({ api: first.api });
  await vi.waitFor(() => expect(document.documentElement.dataset.theme).toBe('dark'));
  ipc.dispatchEvent(new Event('auth:changed'));
  expect(first.close).toHaveBeenCalledOnce();
  expect(document.documentElement.dataset.themeId).toBe('paper');
  first.subscribe.mock.calls[0]![1].onLive();
  expect(first.active).toHaveBeenCalledOnce();
  useConnection.setState({ api: second.api });
  await vi.waitFor(() => expect(document.documentElement.dataset.theme).toBe('dark'));
});

it('retains the newer live snapshot and lets the stream retry a failed resync', async () => {
  const owner = account('dark');
  const older = Promise.withResolvers<ThemeActive>();
  owner.active.mockReturnValueOnce(older.promise);
  select(owner);
  useConnection.setState({ api: owner.api });
  const stream = owner.subscribe.mock.calls[0]![1];
  stream.onLive();
  await vi.waitFor(() => expect(document.documentElement.dataset.theme).toBe('dark'));
  older.resolve({ ...owner.snapshot, mode: 'light' });
  await older.promise;
  expect(document.documentElement.dataset.theme).toBe('dark');
  owner.active.mockRejectedValueOnce(new Error('offline'));
  await expect(stream.resync()).rejects.toThrow('offline');
  owner.snapshot.mode = 'light';
  await stream.resync();
  expect(document.documentElement.dataset.theme).toBe('light');
});

it('re-reads a selected file theme when its catalog entry changes at the same revision', async () => {
  const owner = account('dark');
  owner.snapshot.themeId = 'file:custom';
  select(owner);
  useConnection.setState({ api: owner.api });
  await vi.waitFor(() => expect(document.documentElement.dataset.theme).toBe('dark'));
  owner.active.mockResolvedValueOnce({ ...owner.snapshot, mode: 'light' });
  owner.subscribe.mock.calls[0]![1].onEvent({ kind: 'catalog' });
  await vi.waitFor(() => expect(document.documentElement.dataset.theme).toBe('light'));
});

it('retries an interrupted active-event read on the still selected computer', async () => {
  const owner = account('dark');
  select(owner);
  useConnection.setState({ api: owner.api });
  await vi.waitFor(() => expect(document.documentElement.dataset.theme).toBe('dark'));
  owner.active.mockRejectedValueOnce(new Error('offline')).mockResolvedValueOnce({ ...owner.snapshot, mode: 'light' });
  owner.subscribe.mock.calls[0]![1].onEvent({ kind: 'active' });
  await vi.waitFor(() => expect(document.documentElement.dataset.theme).toBe('light'), { timeout: 2000 });
});

it('uses the selected client envelopes for account reads, writes and conflict recovery', async () => {
  const { matrixClientFor: realClient } = await vi.importActual<typeof import('../../desktop/src/renderer/src/lib/matrix-client')>('../../desktop/src/renderer/src/lib/matrix-client');
  vi.mocked(matrixClientFor).mockImplementation(realClient);
  let snapshot: ThemeActive = { themeId: 'paper', mode: 'dark', revision: 3, fellBack: false, accent: null };
  let rejectWrite = false;
  let enabled = false;
  let reachable = false;
  const fetchFn = vi.fn(async (url: string, init?: RequestInit) => {
    const path = new URL(url).pathname;
    if (path.endsWith('/system.describe')) {
      if (!reachable) throw new TypeError('offline');
      const flags = Object.fromEntries(STUDIO_V2_FLAG_NAMES.map(name => [name, name === 'studio_v2_api' || (name === 'studio_v2' && enabled)]));
      return Response.json({ ok: true, result: { apiVersion: 1, server: 'gateway', version: 'test', flagSource: 'platform', operations: [], flags } });
    }
    if (path.endsWith('/themes.events')) return new Response(null, { status: 403 });
    if (path.endsWith('/themes.apply')) {
      expect(new Headers(init?.headers).get('X-Matrix-Session')).toBe('[17,"primary"]');
      if (rejectWrite) return Response.json({ ok: false, error: { code: 'conflict' } }, { status: 409 });
      const patch = JSON.parse(String(init?.body));
      expect(patch.baseRevision).toBe(snapshot.revision);
      snapshot = { ...snapshot, mode: patch.mode, revision: snapshot.revision + 1 };
    } else if (!path.endsWith('/themes.active')) throw new Error('Unexpected request');
    return Response.json({ ok: true, result: snapshot });
  });
  const api = createApiClient({ baseUrl: 'https://test.invalid', getRuntimeSlot: () => 'main', fetchFn });
  useConnection.setState({ api, authGeneration: 17, runtimeSlot: 'primary' });
  const client = realClient(api);
  await client.flags.refresh();
  expect(client.flags.loaded).toBe(false);
  expect(useAppearance.getState().serverTheme).toBeNull();
  reachable = true;
  enabled = true;
  window.dispatchEvent(new Event('online'));
  await vi.waitFor(() => expect(useAppearance.getState().serverTheme?.revision).toBe(3));
  await useAppearance.getState().setMode('light');
  expect(useAppearance.getState().serverTheme?.revision).toBe(4);
  expect(document.documentElement.dataset.theme).toBe('light');
  rejectWrite = true;
  snapshot = { ...snapshot, revision: 5, mode: 'dark' };
  await useAppearance.getState().setMode('system');
  expect(useAppearance.getState().error).toMatch(/changed on another device/);
  expect(document.documentElement.dataset.theme).toBe('dark');
  enabled = false;
  await client.flags.refresh();
  expect(useAppearance.getState().serverTheme).toBeNull();
  expect(document.documentElement.dataset.theme).toBe('light');
});
