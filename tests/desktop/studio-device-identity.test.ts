import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, it } from 'vitest';
import { registerStudioDeviceIdentityIpc } from '@desktop/main/ipc/studio-device-identity';
import { createLocalStore } from '@desktop/main/persistence/local-store';
import { windowMayInvoke } from '@desktop/shared/terminal-window';

const CHANNEL = 'studio:device-id';
const old = 'c25c1b02-8e4a-474b-8652-9908a340c220';
const other = '589f4cec-04b4-45be-a9c2-7b6dc35546b9';

function main(dir: string) {
  let handler: ((sender: unknown, payload: unknown) => Promise<unknown>) | undefined;
  registerStudioDeviceIdentityIpc({ handle(channel, listener) {
    expect(channel).toBe(CHANNEL);
    handler = listener;
  } }, createLocalStore({ dir }), (sender, channel) =>
    (sender === 'main' || sender === 'terminal') && windowMayInvoke(sender, channel));
  return async (sender: string, payload: unknown = {}) => {
    if (!handler) throw new Error('Missing Studio device getter');
    return handler(sender, payload);
  };
}

it('adopts an existing valid renderer UUID once and returns the same authority after reopening the profile', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'studio-device-'));
  try {
    const invoke = main(dir);
    await expect(invoke('terminal', { legacyDeviceId: other })).rejects.toThrow('invalid request');
    await expect(invoke('untrusted', { legacyDeviceId: other })).rejects.toThrow('invalid request');
    await expect(invoke('main', { legacyDeviceId: 'host-name' })).rejects.toThrow('invalid request');
    expect(await Promise.all([invoke('main', { legacyDeviceId: old }), invoke('main', { legacyDeviceId: other })]))
      .toEqual([{ deviceId: old }, { deviceId: old }]);
    expect(await main(dir)('main')).toEqual({ deviceId: old });
  } finally { await rm(dir, { recursive: true, force: true }); }
});

it('creates one persistent UUID when the profile has no previous identity', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'studio-device-'));
  try {
    const first = await main(dir)('main');
    expect(first).toMatchObject({ deviceId: expect.stringMatching(/^[a-f0-9-]{36}$/) });
    expect(await main(dir)('main')).toEqual(first);
  } finally { await rm(dir, { recursive: true, force: true }); }
});
