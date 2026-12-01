import { createHmac } from 'node:crypto';
import * as fs from 'node:fs/promises';
import { appendFile, chmod, mkdir, mkdtemp, rm, stat, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createUpgradeBlobStore } from '../../packages/gateway/src/free-upgrade/blob-store.js';
import { captureHome, restoreHome, verifyHome, type HomeEntry } from '../../packages/gateway/src/free-upgrade/home.js';

import { FREE_UPGRADE_CONTROL_PATH, freeUpgradeCommandProofInput, type FreeUpgradeCommand } from '@matrix-os/contracts/free-upgrade-transfer';
import { createExecutionAdmissionFence } from '../../packages/gateway/src/execution-admission-fence.js';
import { createGuestUpgradeControl } from '../../packages/gateway/src/free-upgrade/routes.js';
import { createStagedUpgradeApp } from '../../packages/gateway/src/free-upgrade/staged.js';

vi.mock('node:fs/promises', async original => ({ ...await original<typeof import('node:fs/promises')>() }));

const signal = new AbortController().signal;
const commandTarget = { id: '39bb4a88-bd78-4b9f-8011-b6f73dbdf21c', owner: 'user_owner', machine: 'machine' };
const store = createUpgradeBlobStore({
  ...commandTarget,
  operation: 'capture_warm', expiresAt: 1, storageToken: 'a'.repeat(64),
}, 'https://storage.example.test', signal);

let root: string;
beforeEach(async () => { root = await mkdtemp(join(tmpdir(), 'free-upgrade-home-')); });
afterEach(async () => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
  await chmod(join(root, 'read-only'), 0o700).catch((error: NodeJS.ErrnoException) => {
    if (error.code !== 'ENOENT') throw error;
  });
  await rm(root, { recursive: true, force: true });
});

describe('Free upgrade owner home transfer', () => {
  it('exposes health and authenticated upgrade commands while the owner gateway is paused', async () => {
    const staged = createStagedUpgradeApp();
    expect((await staged.request('/health')).status).toBe(200);
    expect((await staged.request('/api/files')).status).toBe(404);
    expect((await staged.request(FREE_UPGRADE_CONTROL_PATH, { method: 'POST', body: '{}' })).status).toBe(401);
  });

  it('excludes the terminal token generated independently on the destination', async () => {
    await mkdir(join(root, '.cache/matrix'), { recursive: true });
    await writeFile(join(root, '.cache/matrix/terminal-agent.token'), '');
    await writeFile(join(root, 'notes.txt'), '');
    const manifest = await captureHome(root, store, signal, false);
    expect(manifest.map(entry => entry.path)).toContain('notes.txt');
    expect(manifest.map(entry => entry.path)).not.toContain('.cache/matrix/terminal-agent.token');
  });

  it('defers a file that grows during the warm copy to the final capture', async () => {
    const path = join(root, 'building.txt');
    await writeFile(path, 'before');
    const capture = store.capture.bind(store);
    vi.stubGlobal('fetch', vi.fn(async () => Response.json({ exists: true })));
    vi.spyOn(store, 'capture').mockImplementationOnce(async (stream, limit) => {
      await appendFile(path, '-after');
      return capture(stream, limit);
    });
    await expect(captureHome(root, store, signal, true)).resolves.toEqual([]);
    await expect(captureHome(root, store, signal, false)).resolves.toMatchObject([{ path: 'building.txt' }]);
  });

  it('removes a warm-only file under a read-only directory and restores the final mode', async () => {
    const directory: HomeEntry = { path: 'read-only', type: 'directory', mode: 0o555 };
    const previous: HomeEntry[] = [directory, {
      path: 'read-only/removed.txt', type: 'file', mode: 0o644, fingerprint: 'warm-only', parts: [],
    }];
    await restoreHome(root, previous, [], store, signal);
    await restoreHome(root, [directory], previous, store, signal);
    await expect(stat(join(root, 'read-only/removed.txt'))).rejects.toMatchObject({ code: 'ENOENT' });
    await expect(verifyHome(root, [directory], signal)).resolves.toBeUndefined();
  });

  it('retries final restore after turning a warm directory into a file', async () => {
    const warm: HomeEntry[] = [
      { path: 'replaced', type: 'directory', mode: 0o700 },
      { path: 'replaced/old.txt', type: 'file', mode: 0o644, fingerprint: 'warm-only', parts: [] },
    ];
    const final: HomeEntry[] = [
      { path: 'replaced', type: 'file', mode: 0o644, fingerprint: 'final', parts: [] },
    ];
    await restoreHome(root, warm, [], store, signal);
    await restoreHome(root, final, warm, store, signal);
    await expect(restoreHome(root, final, warm, store, signal)).resolves.toBeUndefined();
    await expect(verifyHome(root, final, signal)).resolves.toBeUndefined();
  });

  it('resumes scheduled work once when the source is thawed while runs are draining', async () => {
    const { owner, machine } = commandTarget;
    const token = 'synthetic-platform-token';
    const sign = (value: string) => createHmac('sha256', token).update(value).digest('hex');
    vi.stubEnv('MATRIX_MACHINE_ID', machine);
    vi.stubEnv('MATRIX_CLERK_USER_ID', owner);
    vi.stubEnv('MATRIX_FREE_UPGRADE_STAGED', 'false');
    vi.stubEnv('UPGRADE_TOKEN', token);
    const receipt = join(root, 'resume.result');
    await writeFile(receipt, 'complete\n');
    const openReceipt = fs.open;
    vi.spyOn(fs, 'open').mockRejectedValueOnce(Object.assign(new Error('missing receipt'), { code: 'ENOENT' }))
      .mockImplementation(() => openReceipt(receipt));
    const fence = createExecutionAdmissionFence();
    const onFence = vi.fn();
    const onResume = vi.fn(() => expect(fence.blocked).toBe(false));
    const { app } = createGuestUpgradeControl({ fence, idle: () => false, onFence, onResume, cancelRuns: vi.fn() });
    const command = (operation: FreeUpgradeCommand['operation']) => {
      const body = { ...commandTarget, operation, expiresAt: Date.now() + 10_000 };
      return app.request('/', {
        method: 'POST', body: JSON.stringify(body),
        headers: {
          authorization: `Bearer ${token}`, 'content-type': 'application/json',
          'x-platform-verified': sign(owner), 'x-matrix-upgrade-command': sign(freeUpgradeCommandProofInput(body)),
        },
      });
    };
    expect((await command('quiesce')).status).toBe(202);
    expect(fence.blocked).toBe(true);
    expect(onFence).toHaveBeenCalledOnce();
    expect((await command('resume_source')).status).toBe(200);
    expect((await command('resume_source')).status).toBe(200);
    expect(onResume).toHaveBeenCalledOnce();
    expect(fence.blocked).toBe(false);
  });
});
