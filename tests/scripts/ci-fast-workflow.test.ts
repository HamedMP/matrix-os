import { spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { parse } from 'yaml';

type Step = { name?: string; run?: string; uses?: string; if?: string; env?: Record<string, unknown>; with?: Record<string, unknown> };
type Job = { 'timeout-minutes'?: number; needs?: string | string[]; 'runs-on': string; outputs?: Record<string, string>; strategy?: { matrix?: Record<string, unknown> }; steps: Step[]; uses?: string };
const source = readFileSync(join(process.cwd(), '.github/workflows/ci.yml'), 'utf8');
const workflow = parse(source) as { concurrency: Record<string, unknown>; jobs: Record<string, Job> };
const scripts = JSON.parse(readFileSync(join(process.cwd(), 'package.json'), 'utf8')).scripts;
const runs = (job: Job) => job.steps.map(step => step.run ?? '').join('\n');
// A job that calls a local reusable workflow (Mobile Tests) runs that workflow's steps, so policies check those.
const stepsOf = (job: Job): Step[] => job.uses
  ? Object.values((parse(readFileSync(join(process.cwd(), job.uses), 'utf8')) as { jobs: Record<string, Job> }).jobs).flatMap(stepsOf)
  : job.steps;

describe('fast CI preserves validation while removing serialized work', () => {
  it('routes the required archive journey to built Electron instead of the general web lane', () => {
    const steps = workflow.jobs.e2e.steps;
    const file = 'tests/e2e/desktop/chat-archive-feedback.e2e.test.ts';
    const general = steps.find(step => step.name === 'Run E2E tests')!;
    expect(general.if).toContain("matrix.lane == 'general'");
    expect(general.run).toContain(`--exclude ${file}`);
    const build = steps.findIndex(step => step.name === 'Build Desktop for Electron E2E');
    const journey = steps.findIndex(step => step.run?.includes(file) && step.if?.includes("matrix.lane == 'electron'"));
    expect(journey).toBeGreaterThan(build);
    expect(steps[journey]?.env?.MATRIX_DESKTOP_E2E_REQUIRED).toBe('1');
    expect(steps[journey]?.run).toContain('xvfb-run --auto-servernum bun run test:e2e:run');
  });
  it('installs browsers on the prepared pool or a supported pinned Ubuntu release', () => {
    // Browser installs must never fall through to ubuntu-latest's unsupported
    // image. The pool selector and its actual emitted fallback are exercised
    // by select-runner.test.ts; this checks every browser-install job is wired.
    const browserJobs = Object.values(workflow.jobs).filter(job =>
      stepsOf(job).some(step => step.run?.includes('playwright install')),
    );
    expect(browserJobs).toContain(workflow.jobs.e2e);
    for (const job of browserJobs) expect(['ubuntu-22.04', 'ubuntu-24.04', '${{ needs.changes.outputs.browser_runner }}']).toContain(job['runs-on']);
  });

  it('bootstraps every Bun lane with the exact qualified version without API tag discovery', () => {
    const setups = Object.values(workflow.jobs).flatMap(job =>
      stepsOf(job).filter(step => step.uses?.startsWith('oven-sh/setup-bun@')),
    );
    expect(setups.length).toBeGreaterThan(0);
    for (const step of setups) {
      // setup-bun resolves only floating versions through GitHub's tags API.
      // 1.4.3 is the runtime used by the preceding successful full CI run.
      expect(step.with?.['bun-version']).toBe('1.4.3');
      expect(step.with?.['bun-download-url']).toBeUndefined();
    }
  });

  it('checks the real pattern scanner dependency before every unit shard', () => {
    const steps = workflow.jobs.unit.steps;
    const scanner = steps.findIndex(step => step.run?.includes('rg --version'));
    const test = steps.findIndex(step => step.run?.startsWith('GITHUB_SHA="$UNIT_SOURCE_SHA" bun run test --'));
    expect(scanner).toBeGreaterThanOrEqual(0);
    expect(scanner).toBeLessThan(test);
    expect(steps[scanner]?.if).toBe(steps[test]?.if);
    expect(workflow.jobs.unit.strategy?.matrix?.shard).toEqual([1, 2, 3, 4]);
  });

  it('starts every lane right after classification so lanes run in parallel', () => {
    for (const id of ['unit', 'e2e', 'shell-production-build', 'sync-client', 'typecheck']) {
      expect(workflow.jobs[id].needs, id).toBe('changes');
    }
    const gate = workflow.jobs['ci-results'];
    for (const id of ['unit', 'e2e', 'sync-client', 'shell-production-build', 'funded-postgres', 'funded-host-root']) {
      expect(gate.needs).toContain(id);
    }
    expect(workflow.concurrency['cancel-in-progress']).toBe("${{ github.event_name == 'pull_request' || (github.event_name == 'workflow_dispatch' && github.ref != 'refs/heads/main') }}");
  });

  it('builds prerequisites once in each funded and E2E job before direct test execution', () => {
    expect(scripts['test:prepare']).toContain('@matrix-os/integrations-mcp');
    expect(scripts['test:prepare'].match(/node packages\/gateway\/native\/build\.mjs/g)).toHaveLength(1);
    expect(scripts['test:e2e:run']).toBe('NODE_OPTIONS="${NODE_OPTIONS:+$NODE_OPTIONS }--no-experimental-webstorage" node node_modules/vitest/vitest.mjs run --config vitest.e2e.config.ts');
    for (const id of ['e2e', 'funded-postgres']) {
      const commands = runs(workflow.jobs[id]);
      expect(commands.match(/bun run test:prepare/g)).toHaveLength(1);
      expect(commands).not.toMatch(/bun run test(?: |:e2e )/);
      expect(commands.indexOf('bun run test:prepare')).toBeLessThan(commands.indexOf(id === 'e2e' ? 'bun run test:e2e:run' : 'pnpm exec vitest run'));
    }
  });

  it('runs general and Electron E2E lanes in parallel without changing explicit regressions', () => {
    expect(workflow.jobs.e2e.strategy?.matrix?.lane).toEqual(['general', 'electron']);
    const steps = workflow.jobs.e2e.steps;
    expect(steps.find(s => s.name === 'Run E2E tests')?.if).toContain("matrix.lane == 'general'");
    expect(steps.find(s => s.name === 'Build Desktop for Electron E2E')?.if).toContain("matrix.lane == 'electron'");
    for (const step of steps.filter(s => s.env?.MATRIX_DESKTOP_E2E_REQUIRED === '1')) {
      expect(step.if).toContain("matrix.lane == 'electron'");
      expect(step.run).toContain('xvfb-run --auto-servernum bun run test:e2e:run');
    }
  });

  it('runs the account organization picker after the required Electron build', () => {
    const steps = workflow.jobs.e2e.steps;
    const build = steps.findIndex(step => step.name === 'Build Desktop for Electron E2E');
    const picker = steps.findIndex(step => step.name === 'Run required Desktop account organization picker');
    expect(picker).toBeGreaterThan(build);
    expect(steps[picker]?.if).toContain("matrix.lane == 'electron'");
    expect(steps[picker]?.env?.MATRIX_DESKTOP_E2E_REQUIRED).toBe('1');
    expect(steps[picker]?.run).toBe('xvfb-run --auto-servernum bun run test:e2e:run -- tests/e2e/desktop/account-organization-picker.e2e.test.ts');
  });

  it('runs the built owner organization sharing journey in Electron CI', () => {
    const steps = workflow.jobs.e2e.steps;
    const build = steps.findIndex(step => step.name === 'Build Desktop for Electron E2E');
    const sharing = steps.findIndex(step => step.name === 'Run required Desktop owner organization sharing');
    expect(sharing).toBeGreaterThan(build);
    expect(steps[sharing]?.if).toContain("matrix.lane == 'electron'");
    expect(steps[sharing]?.env?.MATRIX_DESKTOP_E2E_REQUIRED).toBe('1');
    expect(steps[sharing]?.run).toBe('xvfb-run --auto-servernum bun run test:e2e:run -- tests/e2e/desktop/app-org-sharing.e2e.test.ts');
  });

  it('runs the built installed app window journey in Electron CI', () => {
    const steps = workflow.jobs.e2e.steps;
    const build = steps.findIndex(step => step.name === 'Build Desktop for Electron E2E');
    const installed = steps.findIndex(step => step.name === 'Run required Desktop installed app windows');
    expect(installed).toBeGreaterThan(build);
    expect(steps[installed]?.if).toContain("matrix.lane == 'electron'");
    expect(steps[installed]?.env?.MATRIX_DESKTOP_E2E_REQUIRED).toBe('1');
    expect(steps[installed]?.run).toBe('xvfb-run --auto-servernum bun run test:e2e:run -- tests/e2e/desktop/installed-app-window.e2e.test.ts');
  });

  it('allows browser setup and general E2E execution to finish within the job budget', () => {
    // The current lane exhausted its old 15-minute budget after over 11 minutes
    // of browser setup, cancelling tests about 2.5 minutes into their execution.
    expect(workflow.jobs.e2e['timeout-minutes']).toBe(30);
  });

  it('keeps the Playwright hosted fallback pinned to Ubuntu 24.04', () => {
    expect(workflow.jobs.e2e['runs-on']).toBe('${{ needs.changes.outputs.browser_runner }}');
    expect(workflow.jobs.changes.outputs?.browser_runner).toBe("${{ steps.runner.outputs.browser_runner || 'ubuntu-24.04' }}");
  });

  it('builds node-pty from source before E2E prerequisites', () => {
    const steps = workflow.jobs.e2e.steps;
    const install = steps.findIndex(step => step.run === 'pnpm install --frozen-lockfile');
    const rebuild = steps.findIndex(step => step.run === 'node scripts/build-node-pty.mjs');
    const prepare = steps.findIndex(step => step.run === 'bun run test:prepare');

    expect(rebuild).toBeGreaterThan(install);
    expect(rebuild).toBeLessThan(prepare);

    const builder = readFileSync(join(process.cwd(), 'scripts/build-node-pty.mjs'), 'utf8');
    expect(builder).toContain("require.resolve('node-gyp/bin/node-gyp.js'");
    expect(builder).toContain("join(nodePtyRoot, 'build', 'Release', 'pty.node')");
    expect(builder).toContain("require('node-pty')");
    expect(builder).toContain('} catch (error) {');
    expect(builder).toContain('error instanceof Error ? error.stack ?? error.message : error');
  });

  it('retains frozen installs and keyed Next and browser caches', () => {
    // Docker-service and root-container jobs must stay hosted; exact pool job
    // admission is covered by select-runner.test.ts.
    expect(workflow.jobs['funded-postgres']['runs-on']).toBe('ubuntu-latest');
    expect(workflow.jobs['funded-host-root']['runs-on']).toBe('ubuntu-latest');
    for (const id of ['shell-production-build', 'e2e']) {
      const cache = workflow.jobs[id].steps.find(s => s.uses?.startsWith('actions/cache/restore@'));
      expect(cache?.with?.key).toContain('runner.os');
      expect(cache?.with?.key).toContain('runner.arch');
      expect(cache?.with?.key).toContain('node24-pnpm10.33.4');
      expect(cache?.with?.key).toContain('pnpm-lock.yaml');
      expect(runs(workflow.jobs[id])).toContain('pnpm install --frozen-lockfile');
    }
    const browsers = workflow.jobs.e2e.steps.filter(s => s.run?.includes('playwright install'));
    expect(browsers).toHaveLength(2);
    // Install verifies each workspace's potentially different Chromium revision even on cache hits.
    expect(browsers.every(s => !s.if?.includes('cache-hit'))).toBe(true);
  });

  it('saves caches only after a cache miss, from the run that produced them', () => {
    const steps = Object.values(workflow.jobs).flatMap(stepsOf);
    expect(steps.some(s => s.uses?.startsWith('actions/cache@'))).toBe(false);
    const saves = steps.filter(s => s.uses?.startsWith('actions/cache/save@'));
    expect(saves).toHaveLength(2);
    for (const save of saves) expect(save.if).toMatch(/cache-hit != 'true'/);
    const nodeCaches = steps.filter(s => s.uses?.startsWith('actions/setup-node@') && s.with?.cache !== undefined);
    expect(nodeCaches.length).toBeGreaterThan(0);
    for (const step of nodeCaches) expect(step.with?.cache).toBe('pnpm');
    for (const [id, job] of Object.entries(workflow.jobs)) {
      if (!stepsOf(job).some(s => s.uses?.startsWith('actions/cache/save@') || s.with?.cache !== undefined)) continue;
      expect([job.needs].flat(), id).toContain('changes');
    }
  });

  it('uploads shard-specific JSON profiling even after failing tests', () => {
    const steps = workflow.jobs.unit.steps;
    const test = steps.find(s => s.run?.startsWith('GITHUB_SHA="$UNIT_SOURCE_SHA" bun run test --'));
    expect(test?.run).toContain('--reporter=default --reporter=json');
    expect(test?.run).toContain('output/ci/unit-${{ matrix.shard }}.json');
    const upload = steps.find(s => s.name === 'Upload unit profiling');
    expect(upload?.if).toContain('always()');
    expect(upload?.with?.name).toBe('unit-profile-${{ matrix.shard }}');
    expect(upload?.with?.['retention-days']).toBe(7);
  });

});

describe('Docker image export runner capacity', () => {
  // Runs the real step with a stubbed df: a small disk still gets cleaned, a roomy one skips the slow delete.
  it.each(['docker-build', 'docker-smoke', 'docker-scenarios'])('%s deletes unused tools only when disk is short', id => {
    const docker = parse(readFileSync('.github/workflows/docker-test.yml', 'utf8')).jobs[id];
    const step = docker.steps.find((candidate: {name?: string}) => candidate.name?.startsWith('Free runner disk'));
    const directory = mkdtempSync(join(tmpdir(), 'docker-disk-'));
    try {
      const calls = join(directory, 'calls');
      const stub = (name: string, body: string) => writeFileSync(join(directory, name), `#!/bin/bash\n${body}\n`, { mode: 0o755 });
      stub('df', 'if [ "$1" = "--output=avail" ]; then printf " Avail\\n   %sG\\n" "$FREE_GB"; fi');
      stub('sudo', 'echo "sudo $*" >> "$CALLS"');
      stub('docker', 'echo "docker $*" >> "$CALLS"');
      const deleted = (free: string) => {
        writeFileSync(calls, '');
        const result = spawnSync('bash', ['-e', '-c', step.run], { encoding: 'utf8', timeout: 10_000,
          env: { PATH: `${directory}:${process.env.PATH}`, CALLS: calls, FREE_GB: free } });
        expect(result.status, result.stderr).toBe(0);
        return readFileSync(calls, 'utf8').includes('sudo rm -rf ');
      };
      expect(deleted('14')).toBe(true);
      expect(deleted('86')).toBe(false);
    } finally { rmSync(directory, { recursive: true, force: true }); }
  });
  it('frees unused hosted tools before building the image and retains artifact integrity checks', () => {
    const docker = parse(readFileSync('.github/workflows/docker-test.yml', 'utf8')).jobs['docker-build'];
    const cleanup = docker.steps.findIndex((step: {name?: string}) => step.name === 'Free runner disk before Docker build');
    const build = docker.steps.findIndex((step: {uses?: string}) => step.uses?.startsWith('docker/build-push-action@'));
    const save = docker.steps.findIndex((step: {name?: string}) => step.name === 'Save Docker image artifact');
    expect(cleanup).toBeGreaterThanOrEqual(0);
    expect(cleanup).toBeLessThan(build);
    expect(build).toBeLessThan(save);
    expect(docker.steps[cleanup].if).toBe(docker.if);
    expect(docker.steps[cleanup].run).toContain('sudo rm -rf ');
    expect(docker.steps[cleanup].run).not.toMatch(/\/tmp\/matrix-os|hostedtoolcache\/node|docker system prune/);
    expect(docker.steps[build].with.outputs).toBe('type=docker,dest=${{ runner.temp }}/matrix-os-dev-ci.tar');
    expect(docker.steps[build].with['cache-to']).toBe("${{ github.event_name != 'pull_request' && 'type=gha,mode=max,scope=dev-image' || '' }}");
    const prune = docker.steps[save].run.indexOf('docker buildx prune --all --force');
    expect(prune).toBeGreaterThanOrEqual(0);
    expect(prune).toBeLessThan(docker.steps[save].run.indexOf('gzip -1 <'));
    expect(docker.steps[save].run).toContain('df -h "$RUNNER_TEMP"');
    expect(readFileSync('.github/workflows/docker-test.yml', 'utf8')).not.toMatch(/\/tmp\/(?:matrix-os-dev-ci|docker-image)/);
    expect(docker.steps[save].run).toContain('gzip -t "$RUNNER_TEMP/matrix-os-dev-ci.tar.gz"');
    expect(docker.steps[save].run).toContain('test "$(stat -c%s "$RUNNER_TEMP/matrix-os-dev-ci.tar.gz")" -gt 1000000');
  });
});
