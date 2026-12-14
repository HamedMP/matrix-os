// A pull request that changes only the mobile app must not wait on web and gateway
// lanes that cannot test it, yet the required CI Results check must still go red
// when the mobile tests fail. These tests drive the real classifier, the real job
// conditions in ci.yml, and the real CI Results script end to end.
import { describe, expect, it } from 'vitest';
import { spawnSync } from 'node:child_process';
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { parse } from 'yaml';
import { sourceChangeScript } from '../../scripts/ci/changes.mjs';
import { listMobileRootTests } from '../../scripts/ci/mobile-root-tests.mjs';

type Outputs = Record<string, string>;
type Job = {
  name?: string;
  if?: string;
  uses?: string;
  with?: Record<string, unknown>;
  needs?: string | string[];
  outputs?: Record<string, string>;
  environment?: string;
  'timeout-minutes'?: number;
  steps?: Array<{ name?: string; run?: string; uses?: string; with?: Record<string, unknown>; env?: Record<string, string> }>;
};
type Workflow = { on?: Record<string, { paths?: string[] } | null>; jobs: Record<string, Job> };
type Event = { name: 'pull_request' | 'push' | 'workflow_dispatch'; draft?: boolean; stale?: boolean };

const root = process.cwd();
const readWorkflow = (file: string) => parse(readFileSync(join(root, '.github/workflows', file), 'utf8')) as Workflow;
const ci = readWorkflow('ci.yml');

// The jobs that cannot test a change confined to apps/mobile.
const WEB_AND_GATEWAY_LANES = [
  'agent-sdk-compatibility',
  'collaboration-postgres',
  'e2e',
  'funded-host-root',
  'funded-postgres',
  'native-stdout-linux',
  'routine-postgres',
  'shell-production-build',
  'support-login-install',
  'sync-client',
  'typecheck',
  'unit',
];
const SOURCE_LANES = [...WEB_AND_GATEWAY_LANES, 'patterns', 'react-doctor'].sort();

/** Evaluates a GitHub expression, bare or wrapped in `${{ }}`, with JS semantics for ==, !=, && and ||. */
function evaluate(expression: string, context: Record<string, unknown>): unknown {
  const body = expression.trim().replace(/^\$\{\{\s*|\s*\}\}$/g, '')
    // `needs.shell-production-build.result` is a property path in GitHub, a subtraction in JS.
    .replace(/\.([A-Za-z_]\w*(?:-[\w-]+)+)/g, "['$1']");
  const names = Object.keys(context);
  return Function(...names, 'always', 'cancelled', `return (${body});`)(...names.map((name) => context[name]), () => true, () => false);
}

function interpolate(template: string, context: Record<string, unknown>): string {
  return template.replace(/\$\{\{\s*([\s\S]*?)\s*\}\}/g, (_, expression: string) => String(evaluate(expression, context) ?? ''));
}

function githubContext(event: Event) {
  return {
    event_name: event.name,
    sha: '0123456789012345678901234567890123456789',
    event: event.name === 'pull_request' ? { pull_request: { draft: event.draft ?? false } } : {},
  };
}

/** Runs scripts/ci/changes.mjs against a fake `git diff` that lists `files`. */
function classify(files: string[], event: Event = { name: 'pull_request' }): Outputs {
  const tempDir = mkdtempSync(join(tmpdir(), 'matrix-ci-mobile-only-'));
  const fakeBin = join(tempDir, 'bin');
  const githubOutput = join(tempDir, 'github-output');
  mkdirSync(fakeBin);
  writeFileSync(
    join(fakeBin, 'git'),
    `#!/usr/bin/env bash
case "\${1:-}" in
  fetch|cat-file) exit 0 ;;
  diff) printf '%s' "$FAKE_CHANGED_FILES"; exit 0 ;;
esac
echo "unexpected git command: $*" >&2
exit 64
`,
  );
  chmodSync(join(fakeBin, 'git'), 0o755);
  writeFileSync(githubOutput, '');

  try {
    const result = spawnSync('bash', ['-c', sourceChangeScript], {
      cwd: root,
      encoding: 'utf8',
      env: {
        ...process.env,
        PATH: `${fakeBin}:${process.env.PATH ?? ''}`,
        FAKE_CHANGED_FILES: files.map((file) => `${file}\n`).join(''),
        GITHUB_BASE_REF: 'main',
        GITHUB_EVENT_NAME: event.name,
        GITHUB_OUTPUT: githubOutput,
        GITHUB_REF: event.name === 'pull_request' ? 'refs/pull/1/merge' : 'refs/heads/main',
        GITHUB_SHA: githubContext(event).sha,
        MAIN_BEFORE: 'a'.repeat(40),
        PR_ACTION: 'synchronize',
        PR_DRAFT: String(event.draft ?? false),
      },
    });
    expect(result.status, result.stderr).toBe(0);
    return Object.fromEntries(
      readFileSync(githubOutput, 'utf8')
        .split('\n')
        .filter(Boolean)
        .map((line) => [line.slice(0, line.indexOf('=')), line.slice(line.indexOf('=') + 1)]),
    );
  } finally {
    rmSync(tempDir, { recursive: true, force: true });
  }
}

/** The `changes` job outputs that later jobs read, computed from the classifier's step outputs. */
function changesJobOutputs(classified: Outputs, event: Event): Outputs {
  const context = {
    github: githubContext(event),
    steps: {
      changed: { outputs: classified },
      runner: { outputs: {} },
      superseded: { outputs: event.name === 'pull_request' ? { stale: String(event.stale ?? false) } : {} },
    },
  };
  return Object.fromEntries(
    Object.entries(ci.jobs.changes.outputs ?? {}).map(([key, template]) => [key, interpolate(template, context)]),
  );
}

/**
 * Simulates one CI run: every job whose condition holds succeeds unless named in
 * `fail`, every other job is skipped, then the real CI Results script decides.
 */
function simulateCi(
  files: string[],
  options: { event?: Event; fail?: string[]; skip?: string[] } = {},
): { ran: string[]; status: number | null; stderr: string } {
  const event = options.event ?? { name: 'pull_request' };
  const outputs = changesJobOutputs(classify(files, event), event);
  const github = githubContext(event);
  const needs: Record<string, { result: string; outputs?: Outputs }> = { changes: { result: 'success', outputs } };
  const ran: string[] = [];
  for (const [id, job] of Object.entries(ci.jobs)) {
    if (id === 'changes' || id === 'ci-results') continue;
    const runs = !options.skip?.includes(id) && (job.if === undefined || Boolean(evaluate(job.if, { github, needs })));
    if (runs) ran.push(id);
    needs[id] = { result: runs ? (options.fail?.includes(id) ? 'failure' : 'success') : 'skipped' };
  }

  const step = ci.jobs['ci-results'].steps?.find((candidate) => candidate.name === 'Summarize required CI jobs');
  const env = Object.fromEntries(
    Object.entries(step?.env ?? {}).map(([key, template]) => [key, interpolate(template, { github, needs })]),
  );
  const tempDir = mkdtempSync(join(tmpdir(), 'matrix-ci-mobile-results-'));
  try {
    const result = spawnSync('bash', ['-c', step?.run ?? 'exit 99'], {
      encoding: 'utf8',
      env: { ...process.env, ...env, GITHUB_STEP_SUMMARY: join(tempDir, 'summary') },
    });
    return { ran: ran.sort(), status: result.status, stderr: result.stderr };
  } finally {
    rmSync(tempDir, { recursive: true, force: true });
  }
}

const MOBILE_FILES = ['apps/mobile/app/index.tsx', 'apps/mobile/lib/canonical-chat-transcript.ts'];

describe('mobile-only CI', () => {
  it('classifies a change confined to apps/mobile as mobile-only, docs alongside included', () => {
    expect(classify(MOBILE_FILES)).toMatchObject({ should_run: 'true', mobile_only: 'true', mobile_tests: 'true' });
    expect(classify([...MOBILE_FILES, 'docs/dev/mobile-shell.md', 'specs/554-mobile/spec.md', 'apps/mobile/README.md'])).toMatchObject({
      should_run: 'true',
      docs_contract_tests: 'true',
      mobile_only: 'true',
    });
  });

  it.each([
    ['the lockfile', 'pnpm-lock.yaml'],
    ['a shared package', 'packages/contracts/src/chat.ts'],
    ['another package', 'packages/ui/src/button.tsx'],
    ['a workflow', '.github/workflows/mobile-ota-update.yml'],
    ['the shell', 'shell/src/components/Desktop.tsx'],
    // Markdown outside docs/ and specs/ can be product or test input, not documentation.
    ['the agent system prompt', 'home/agents/system-prompt.md'],
    ['a Matrix skill', 'skills/matrix/matrix-apps/SKILL.md'],
    ['a workflow skill', '.agents/skills/wrap-up/SKILL.md'],
    ['the repository guide', 'AGENTS.md'],
  ])('never treats a mobile change that also touches %s as mobile-only', (_name, file) => {
    expect(classify([...MOBILE_FILES, file])).toMatchObject({ should_run: 'true', mobile_only: 'false', mobile_tests: 'true' });
  });

  it('selects the mobile tests from the same inputs that start the Mobile OTA Update workflow', () => {
    const paths = readWorkflow('mobile-ota-update.yml').on?.pull_request?.paths ?? [];
    expect(paths).toContain('.github/workflows/mobile-tests.yml');
    for (const path of paths) {
      const file = path.replace(/\*\*$/, 'src/example.ts');
      expect(classify([file]).mobile_tests, file).toBe('true');
    }
    expect(classify(['shell/src/components/Desktop.tsx']).mobile_tests).toBe('false');
    expect(classify(['packages/ui/src/button.tsx']).mobile_tests).toBe('false');
  });

  it('leaves docs-only, draft and superseded heads unchanged', () => {
    expect(classify(['docs/dev/mobile-shell.md', 'apps/mobile/README.md'])).toMatchObject({
      should_run: 'false',
      docs_contract_tests: 'true',
      mobile_only: 'false',
      mobile_tests: 'false',
    });
    expect(classify(MOBILE_FILES, { name: 'pull_request', draft: true })).toMatchObject({
      should_run: 'false',
      mobile_only: 'false',
      mobile_tests: 'false',
    });
    const stale = { name: 'pull_request', stale: true } as const;
    expect(changesJobOutputs(classify(MOBILE_FILES, stale), stale)).toMatchObject({ mobile_only: 'false', mobile_tests: 'false' });
  });

  it('runs only the light lanes and the mobile lanes for a mobile-only pull request, and passes', () => {
    const run = simulateCi(MOBILE_FILES);
    for (const lane of WEB_AND_GATEWAY_LANES) expect(run.ran, lane).not.toContain(lane);
    expect(run.ran).toEqual(expect.arrayContaining(['mobile-root-tests', 'mobile-tests', 'patterns', 'pr-size', 'react-doctor']));
    expect(run.status, run.stderr).toBe(0);
  });

  it.each([
    ['the mobile tests fail', { fail: ['mobile-tests'] }],
    ['the mobile tests never ran', { skip: ['mobile-tests'] }],
    ['a root suite that imports the app fails', { fail: ['mobile-root-tests'] }],
    ['the root suites that import the app never ran', { skip: ['mobile-root-tests'] }],
    ['the pattern scan fails', { fail: ['patterns'] }],
  ])('turns CI Results red for a mobile-only pull request when %s', (_name, options) => {
    const run = simulateCi(MOBILE_FILES, options);
    expect(run.status).not.toBe(0);
  });

  it('still runs and requires every source lane when a mobile change touches shared code', () => {
    const files = [...MOBILE_FILES, 'pnpm-lock.yaml'];
    const run = simulateCi(files);
    expect(run.ran).toEqual(expect.arrayContaining([...SOURCE_LANES, 'mobile-tests']));
    // The unit shards already run every root suite, including the ones that import the app.
    expect(run.ran).not.toContain('mobile-root-tests');
    expect(run.status, run.stderr).toBe(0);
    expect(simulateCi(files, { fail: ['mobile-tests'] }).status).not.toBe(0);
    expect(simulateCi(files, { skip: ['unit'] }).status).not.toBe(0);
    expect(simulateCi(files, { skip: ['funded-postgres'] }).status).not.toBe(0);
  });

  it('runs the kernel prompt suites when a mobile change also edits the agent system prompt', () => {
    const run = simulateCi([...MOBILE_FILES, 'home/agents/system-prompt.md']);
    expect(run.ran).toEqual(expect.arrayContaining([...SOURCE_LANES, 'mobile-tests']));
    expect(simulateCi([...MOBILE_FILES, 'home/agents/system-prompt.md'], { skip: ['unit'] }).status).not.toBe(0);
  });

  it('keeps web-only pull requests off the mobile lanes', () => {
    const run = simulateCi(['shell/src/components/Desktop.tsx']);
    expect(run.ran).toEqual(expect.arrayContaining(SOURCE_LANES));
    expect(run.ran).not.toContain('mobile-tests');
    expect(run.ran).not.toContain('mobile-root-tests');
    expect(run.status, run.stderr).toBe(0);
  });

  it('runs everything on main and on manual runs, mobile lane included', () => {
    for (const event of [{ name: 'push' }, { name: 'workflow_dispatch' }] as const) {
      const run = simulateCi(MOBILE_FILES, { event });
      expect(run.ran, event.name).toEqual(expect.arrayContaining([...SOURCE_LANES, 'mobile-tests']));
      expect(run.status, run.stderr).toBe(0);
      expect(simulateCi(MOBILE_FILES, { event, fail: ['mobile-tests'] }).status, event.name).not.toBe(0);
    }
  });

  it('shares one mobile test job between CI and the OTA workflow', () => {
    const reusable = readWorkflow('mobile-tests.yml');
    expect(Object.keys(reusable.on ?? {})).toEqual(['workflow_call']);
    const steps = reusable.jobs.test.steps ?? [];
    const runs = steps.map((step) => step.run ?? '').join('\n');
    expect(steps.find((step) => step.uses?.startsWith('actions/checkout@'))?.with?.['fetch-depth']).toBe(0);
    expect(runs).toContain('node scripts/ci/mobile-ota-native-guard.mjs');
    expect(runs).toContain('pnpm --dir apps/mobile exec jest --runInBand');
    expect(runs).toContain('expo export --platform ios --platform android');
    expect(JSON.stringify(reusable)).not.toContain('secrets.');
    for (const step of steps) {
      if (step.uses) expect(step.uses).toMatch(/^[\w.-]+\/[\w.-]+@[0-9a-f]{40}$/);
    }

    expect(ci.jobs['mobile-tests'].uses).toBe('./.github/workflows/mobile-tests.yml');
    const ota = readWorkflow('mobile-ota-update.yml');
    expect(ota.jobs.test.uses).toBe('./.github/workflows/mobile-tests.yml');
    expect(ota.jobs['publish-preview'].needs).toBe('test');
  });

  it('tests draft pull requests and preview publishes in the OTA workflow, and leaves ready pull requests to CI', () => {
    const condition = readWorkflow('mobile-ota-update.yml').jobs.test.if ?? '';
    const otaTests = (github: object, action = '') => Boolean(evaluate(condition, { github, inputs: { action } }));
    expect(otaTests({ event_name: 'pull_request', event: { pull_request: { draft: true } } })).toBe(true);
    expect(otaTests({ event_name: 'pull_request', event: { pull_request: { draft: false } } })).toBe(false);
    expect(otaTests({ event_name: 'workflow_dispatch', event: {} }, 'publish-preview')).toBe(true);
    expect(otaTests({ event_name: 'workflow_dispatch', event: {} }, 'promote-production')).toBe(false);
    expect(otaTests({ event_name: 'workflow_dispatch', event: {} }, 'rollback')).toBe(false);
  });

  it('runs the root suites that import or read the mobile app in the mobile-only lane', () => {
    const run = ci.jobs['mobile-root-tests'].steps?.map((step) => step.run ?? '').join('\n') ?? '';
    expect(run).toContain('node scripts/ci/mobile-root-tests.mjs');
    expect(run).toContain('bun run test -- "${suites[@]}"');

    const suites = listMobileRootTests(root);
    expect(suites).toEqual(expect.arrayContaining([
      'tests/gateway/notification-events-api.test.ts',
      'tests/shell/canonical-chat-input-parity.test.ts',
      'tests/ui/agent-gallery-mobile-parity.test.ts',
    ]));
    for (const suite of suites) {
      expect(suite).toMatch(/^tests\/(?!e2e\/).+\.test\.tsx?$/);
      expect(readFileSync(join(root, suite), 'utf8')).toContain('apps/mobile');
    }
  });

  it('selects only Vitest suites outside the E2E tree that mention apps/mobile', () => {
    const fixture = mkdtempSync(join(tmpdir(), 'matrix-mobile-root-tests-'));
    const files: Record<string, string> = {
      'tests/shell/parity.test.ts': "import { buildTranscript } from '../../apps/mobile/lib/canonical-chat-transcript';",
      'tests/ui/gallery.test.tsx': "readFileSync('apps/mobile/components/agents/agent-gallery.tsx');",
      'tests/shell/unrelated.test.ts': "import { x } from '../../shell/src/x';",
      'tests/e2e/desktop/mobile.test.ts': "readFileSync('apps/mobile/app.json');",
      'tests/helpers/mobile-fixture.ts': "export * from '../../apps/mobile/lib/journey';",
    };
    try {
      for (const [path, content] of Object.entries(files)) {
        mkdirSync(dirname(join(fixture, path)), { recursive: true });
        writeFileSync(join(fixture, path), content);
      }
      expect(listMobileRootTests(fixture)).toEqual(['tests/shell/parity.test.ts', 'tests/ui/gallery.test.tsx']);
    } finally {
      rmSync(fixture, { recursive: true, force: true });
    }
  });

  it('documents the mobile-only path for reviewers', () => {
    const readme = readFileSync(join(root, '.github/workflows/README.md'), 'utf8');
    expect(readme).toContain('- `Mobile Tests`');
    expect(readme).toContain('- `Mobile Root Tests`');
    expect(readme).toContain('Mobile-only changes');
    expect(readme).toContain('`mobile-tests.yml`');
  });
});
