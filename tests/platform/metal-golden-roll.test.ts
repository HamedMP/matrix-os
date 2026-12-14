import { spawnSync } from 'node:child_process';
import { copyFileSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

const rollScript = 'distro/metal-host/roll-golden-disk.sh';
const shellcheck = process.env.SHELLCHECK ?? 'shellcheck';

it('parses the golden roll script and avoids grep pipelines that can fail with SIGPIPE', () => {
  const parsed = spawnSync('bash', ['-n', rollScript], { encoding: 'utf8' });
  expect(parsed.status, parsed.stderr).toBe(0);
  const code = readFileSync(rollScript, 'utf8').split('\n').filter((line) => !line.trim().startsWith('#'));
  expect(code.filter((line) => /\|\s*grep\s+-[a-zA-Z]*q/.test(line))).toEqual([]);
});

it.skipIf(spawnSync(shellcheck, ['--version']).error?.code === 'ENOENT')('passes ShellCheck for the golden roll script', () => {
  const checked = spawnSync(shellcheck, ['--severity=style', '--shell=bash', '-x', rollScript], { encoding: 'utf8' });
  expect(checked.status, checked.stdout || checked.stderr).toBe(0);
});

describe('metal golden release reconciliation', () => {
  const prior = { version: 'v2026.11.27-2196', sha256: 'a'.repeat(64) };
  const next = { version: 'v2026.12.07-3935', sha256: 'b'.repeat(64) };
  let dir: string;
  let state: string;
  let marker: string;

  function script(name: string, body: string) {
    writeFileSync(join(dir, name), '#!/usr/bin/env bash\nset -eu\n' + body + '\n', { mode: 0o755 });
  }

  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), 'metal-golden-roll-'));
    state = join(dir, 'state');
    mkdirSync(join(state, 'golden'), { recursive: true });
    marker = join(state, 'active-golden.json');
    writeFileSync(marker, JSON.stringify(prior));
    copyFileSync(rollScript, join(dir, 'roll-golden-disk.sh'));
    script('curl', 'cat "$FIXTURE/channel.json"');
    script('build-golden-disk.sh', 'echo "build $*" >>"$FIXTURE/calls"');
    script('smoke-host.sh', 'echo "smoke $*" >>"$FIXTURE/calls"\nexit "$SMOKE_EXIT"');
    writeFileSync(join(dir, 'channel.json'), JSON.stringify(next));
    writeFileSync(join(state, 'golden', `${next.version}.json`), JSON.stringify({
      version: next.version, lv: `vmvg/golden-${next.version}`, bundleSha256: next.sha256,
    }));
  });

  afterEach(() => rmSync(dir, { recursive: true, force: true }));

  function run(smokeExit = '0') {
    return spawnSync('bash', [join(dir, 'roll-golden-disk.sh')], {
      env: { ...process.env, PATH: `${dir}:${process.env.PATH}`, FIXTURE: dir,
        MATRIX_GOLDEN_STATE_DIR: state, MATRIX_GOLDEN_LOCK_DIR: dir, SMOKE_EXIT: smokeExit },
      encoding: 'utf8',
    });
  }

  it('keeps the previous golden when smoke fails, then activates after a successful retry', () => {
    const failed = run('1');
    expect(failed.status).toBe(1);
    expect(JSON.parse(readFileSync(marker, 'utf8'))).toEqual(prior);
    expect(readFileSync(join(dir, 'calls'), 'utf8')).toContain(`smoke --golden ${next.version}`);

    const ready = run();
    expect(ready.status, ready.stderr).toBe(0);
    expect(JSON.parse(readFileSync(marker, 'utf8'))).toEqual(next);
    const calls = readFileSync(join(dir, 'calls'), 'utf8');
    expect(calls).toContain(`--bundle-sha256 ${next.sha256}`);
    expect(run().status).toBe(0);
    expect(readFileSync(join(dir, 'calls'), 'utf8')).toEqual(calls);
  });

  it('keeps the previous golden when the built disk digest differs from the release', () => {
    writeFileSync(join(state, 'golden', `${next.version}.json`), JSON.stringify({
      version: next.version, lv: `vmvg/golden-${next.version}`, bundleSha256: prior.sha256,
    }));
    expect(run().status).toBe(1);
    expect(JSON.parse(readFileSync(marker, 'utf8'))).toEqual(prior);
    expect(readFileSync(join(dir, 'calls'), 'utf8')).not.toContain('smoke');
  });
});
