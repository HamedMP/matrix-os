import { execFileSync } from 'node:child_process';
import { chmod, mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { outdatedPins } from '../../scripts/check-host-nginx-pins.mjs';

const pins = { nginx: { version: '1.30.8' }, openssl: { version: '3.5.10' } };
const page = (stable: string) => `<h4>Mainline version</h4>nginx-1.31.10.tar.gz<h4>Stable version</h4>nginx-${stable}.tar.gz<h4>Legacy versions</h4>nginx-1.28.3.tar.gz`;
const refs = (...versions: string[]) => versions.map((version) => ({ ref: `refs/tags/openssl-${version}` }));
const directories: string[] = [];
afterEach(async () => { for (const directory of directories.splice(0)) await rm(directory, { recursive: true }); });

describe('bundled nginx pins', () => {
  it('reports newer patch releases numerically and ignores other series and pre-releases', () => {
    expect(outdatedPins(pins, page('1.30.8'), refs('3.5.9', '3.5.10', '3.5.0-beta1'))).toEqual([]);
    expect(outdatedPins(pins, page('1.30.10'), refs('3.5.9', '3.5.11'))).toEqual([
      'nginx 1.30.8 is outdated; 1.30.10 is available', 'OpenSSL 3.5.10 is outdated; 3.5.11 is available']);
    expect(outdatedPins(pins, page('1.32.0'), refs('3.5.10'))[0]).toContain('not the stable series');
  });

  it('fails rather than passing when upstream cannot be read', () => {
    expect(() => outdatedPins(pins, '<html>', refs('3.5.10'))).toThrow();
    expect(() => outdatedPins(pins, page('1.30.8'), [])).toThrow();
  });

  it('records the versions reported by the staged binary in the release metadata', async () => {
    const dist = await mkdtemp(join(tmpdir(), 'matrix-nginx-release-'));
    directories.push(dist);
    await mkdir(join(dist, 'stage/bin'), { recursive: true });
    const binary = join(dist, 'stage/bin/matrix-nginx');
    await writeFile(binary, '#!/bin/sh\nprintf "nginx version: nginx/1.30.8\\nbuilt with OpenSSL 3.5.10 1 Dec 2026\\n" >&2\n');
    await chmod(binary, 0o755);
    execFileSync(process.execPath, ['scripts/host-bundle-release.mjs', 'write-release'], { env: { ...process.env, HOST_BUNDLE_DIST_DIR: dist } });
    expect(JSON.parse(await readFile(join(dist, 'release.json'), 'utf8'))).toMatchObject({ nginx: { version: '1.30.8', openssl: '3.5.10' } });
  });
});
