import { chmod, mkdir, mkdtemp, rm, stat, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { createUpgradeBlobStore } from '../../packages/gateway/src/free-upgrade/blob-store.js';
import { captureHome, restoreHome, verifyHome, type HomeEntry } from '../../packages/gateway/src/free-upgrade/home.js';

const signal = new AbortController().signal;
const store = createUpgradeBlobStore({
  id: '39bb4a88-bd78-4b9f-8011-b6f73dbdf21c', owner: 'user_owner', machine: 'machine',
  operation: 'capture_warm', expiresAt: 1, storageToken: 'a'.repeat(64),
}, 'https://storage.example.test', signal);

let root: string;
beforeEach(async () => { root = await mkdtemp(join(tmpdir(), 'free-upgrade-home-')); });
afterEach(async () => {
  await chmod(join(root, 'read-only'), 0o700).catch((error: NodeJS.ErrnoException) => {
    if (error.code !== 'ENOENT') throw error;
  });
  await rm(root, { recursive: true, force: true });
});

describe('Free upgrade owner home transfer', () => {
  it('excludes the terminal token generated independently on the destination', async () => {
    await mkdir(join(root, '.cache/matrix'), { recursive: true });
    await writeFile(join(root, '.cache/matrix/terminal-agent.token'), '');
    await writeFile(join(root, 'notes.txt'), '');
    const manifest = await captureHome(root, store, signal, false);
    expect(manifest.map(entry => entry.path)).toContain('notes.txt');
    expect(manifest.map(entry => entry.path)).not.toContain('.cache/matrix/terminal-agent.token');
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
});
