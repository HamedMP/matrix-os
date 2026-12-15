import { describe, expect, it } from 'vitest';
import { spawnSync } from 'node:child_process';
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { parse } from 'yaml';
import { sourceChangeScript } from '../../scripts/ci/changes.mjs';

function readWorkflowStepRun(
  root: string,
  workflowPath: string,
  stepName: string,
): string | undefined {
  const workflow = parse(
    readFileSync(join(root, workflowPath), 'utf8'),
  ) as {
    jobs?: {
      changes?: {
        steps?: Array<{
          name?: string;
          run?: string;
        }>;
      };
    };
  };

  return workflow.jobs?.changes?.steps?.find(
    (step) => step.name === stepName,
  )?.run;
}

function readChangeDetectionCheckoutRun(root: string): string | undefined {
  return readWorkflowStepRun(
    root,
    '.github/workflows/ci.yml',
    'Checkout with bounded retry',
  );
}

function readCiResultsRun(root: string): string | undefined {
  const workflow = parse(
    readFileSync(join(root, '.github/workflows/ci.yml'), 'utf8'),
  ) as {
    jobs?: {
      'ci-results'?: {
        steps?: Array<{
          name?: string;
          run?: string;
        }>;
      };
    };
  };

  return workflow.jobs?.['ci-results']?.steps?.find(
    (step) => step.name === 'Summarize required CI jobs',
  )?.run;
}

function runCiResults(ciResultsRun: string, triggerRequested: boolean): number | null {
  const tempDir = mkdtempSync(join(tmpdir(), 'matrix-ci-results-'));
  const summary = join(tempDir, 'summary');

  try {
    return spawnSync('bash', ['-c', ciResultsRun], {
      encoding: 'utf8',
      env: {
        ...process.env,
        AGENT_SDK_COMPATIBILITY_RESULT: 'success',
        CHANGES_RESULT: 'success',
        CI_TRIGGER_REQUESTED: String(triggerRequested),
        DOCS_CONTRACT_RESULT: 'success',
        E2E_RESULT: 'success', MOBILE_ROOT_TESTS_RESULT: 'skipped', MOBILE_TESTS_RESULT: 'skipped',
        FUNDED_POSTGRES_RESULT: 'success',
        ROUTINE_POSTGRES_RESULT: 'success',
        COLLABORATION_POSTGRES_RESULT: 'success',
        FUNDED_HOST_ROOT_RESULT: 'success',
        SUPPORT_LOGIN_INSTALL_RESULT: 'success',
        NATIVE_STDOUT_LINUX_RESULT: 'skipped',
        GITHUB_STEP_SUMMARY: summary,
        OS_VIEW_PARITY_RESULT: 'success',
        PATTERNS_RESULT: 'success',
        PR_SIZE_RESULT: 'success',
        REACT_DOCTOR_RESULT: 'success',
        SHELL_PRODUCTION_BUILD_RESULT: 'success',
        SHOULD_RUN: 'false',
        SYNC_CLIENT_RESULT: 'success',
        TYPECHECK_RESULT: 'success',
        UNIT_RESULT: 'success',
      },
    }).status;
  } finally {
    rmSync(tempDir, { recursive: true, force: true });
  }
}

function runChangeDetectionCheckout(
  checkoutRun: string,
  failuresBeforeSuccess: number,
  checkedOutSha = '0123456789012345678901234567890123456789',
): {
  attempts: string;
  checkoutCompleted: boolean;
  status: number | null;
  stderr: string;
  stdout: string;
} {
  const tempDir = mkdtempSync(join(tmpdir(), 'matrix-ci-checkout-retry-'));
  const fakeBin = join(tempDir, 'bin');
  const fetchAttempts = join(tempDir, 'fetch-attempts');
  const checkoutMarker = join(tempDir, 'checkout-complete');
  mkdirSync(fakeBin);
  writeFileSync(
    join(fakeBin, 'git'),
    `#!/usr/bin/env bash
set -euo pipefail
if [[ " $* " == *" fetch "* ]]; then
  if [[ " $* " != *" $GITHUB_SHA "* ]]; then
    echo "fetch did not request the event commit" >&2
    exit 64
  fi
  if [[ " $* " == *" --depth="* ]] || [[ " $* " != *" --filter=blob:none "* ]]; then
    echo "event commit fetch must retain full history without historical blobs" >&2
    exit 65
  fi
  attempt=0
  if [ -f "$FAKE_GIT_FETCH_ATTEMPTS" ]; then
    attempt="$(cat "$FAKE_GIT_FETCH_ATTEMPTS")"
  fi
  attempt=$((attempt + 1))
  printf '%s' "$attempt" > "$FAKE_GIT_FETCH_ATTEMPTS"
  if [ "$FAKE_GIT_FAILURES_BEFORE_SUCCESS" -lt 0 ] || [ "$attempt" -le "$FAKE_GIT_FAILURES_BEFORE_SUCCESS" ]; then
    exit 1
  fi
fi
if [[ " $* " == *" checkout --force --detach "* ]]; then
  touch "$FAKE_GIT_CHECKOUT_MARKER"
fi
if [[ " $* " == *" rev-parse HEAD "* ]]; then
  printf '%s\\n' "$FAKE_GIT_CHECKED_OUT_SHA"
fi
`,
  );
  chmodSync(join(fakeBin, 'git'), 0o755);

  try {
    const result = spawnSync('bash', ['-c', checkoutRun], {
      cwd: tempDir,
      encoding: 'utf8',
      env: {
        ...process.env,
        PATH: `${fakeBin}:${process.env.PATH ?? ''}`,
        CHECKOUT_BACKOFF_SECONDS: '0',
        CHECKOUT_MAX_ATTEMPTS: '3',
        CHECKOUT_TIMEOUT_SECONDS: '1',
        FAKE_GIT_CHECKOUT_MARKER: checkoutMarker,
        FAKE_GIT_CHECKED_OUT_SHA: checkedOutSha,
        FAKE_GIT_FAILURES_BEFORE_SUCCESS: String(failuresBeforeSuccess),
        FAKE_GIT_FETCH_ATTEMPTS: fetchAttempts,
        GH_TOKEN: 'test-token',
        GITHUB_REF: 'refs/heads/main',
        GITHUB_REPOSITORY: 'HamedMP/matrix-os',
        GITHUB_SERVER_URL: 'https://github.com',
        GITHUB_SHA: '0123456789012345678901234567890123456789',
      },
    });

    return {
      attempts: readFileSync(fetchAttempts, 'utf8'),
      checkoutCompleted: existsSync(checkoutMarker),
      status: result.status,
      stderr: result.stderr,
      stdout: result.stdout,
    };
  } finally {
    rmSync(tempDir, { recursive: true, force: true });
  }
}

function runPullRequestChangeDetection(
  root: string,
  workflowPath: string,
  draft: boolean,
  options: { action?: string } = {},
): {
  output: string;
  status: number | null;
  stderr: string;
} {
  const changeDetectionRun = readWorkflowStepRun(
    root,
    workflowPath,
    workflowPath.endsWith('docker-test.yml')
      ? 'Classify Docker/local-runtime changes'
      : 'Detect source changes',
  );
  if (!changeDetectionRun) {
    throw new Error(`Missing change-detection step in ${workflowPath}`);
  }

  const tempDir = mkdtempSync(join(tmpdir(), 'matrix-ci-pr-trigger-'));
  const fakeBin = join(tempDir, 'bin');
  const githubOutput = join(tempDir, 'github-output');
  mkdirSync(fakeBin);
  writeFileSync(
    join(fakeBin, 'git'),
    `#!/usr/bin/env bash
set -euo pipefail
if [ "\${1:-}" = "fetch" ]; then
  exit 0
fi
if [ "\${1:-}" = "diff" ]; then
  if [[ " $* " == *" -z "* ]]; then
    printf '.github/workflows/docker-test.yml\\0'
  else
    printf '.github/workflows/docker-test.yml\\n'
  fi
  exit 0
fi
echo "unexpected git command: $*" >&2
exit 64
`,
  );
  chmodSync(join(fakeBin, 'git'), 0o755);

  try {
    const result = spawnSync('bash', ['-c', changeDetectionRun], {
      cwd: root,
      encoding: 'utf8',
      env: {
        ...process.env,
        PATH: `${fakeBin}:${process.env.PATH ?? ''}`,
        GITHUB_BASE_REF: 'main',
        GITHUB_EVENT_BEFORE: '',
        GITHUB_EVENT_NAME: 'pull_request',
        GITHUB_OUTPUT: githubOutput,
        GITHUB_REF: 'refs/pull/1/merge',
        GITHUB_SHA: '0123456789012345678901234567890123456789',
        GITHUB_TOKEN: 'test-token',
        PR_ACTION: options.action ?? 'synchronize',
        PR_DRAFT: String(draft),
      },
    });

    return {
      output: existsSync(githubOutput) ? readFileSync(githubOutput, 'utf8') : '',
      status: result.status,
      stderr: result.stderr,
    };
  } finally {
    rmSync(tempDir, { recursive: true, force: true });
  }
}

describe('CI workflows', () => {
  const stripePriceSecrets = [
    [
      'STRIPE_PRICE_MATRIX_STARTER_MONTHLY',
      'stripe-price-matrix-starter-monthly-2026-08-31',
      '1',
    ],
    ['STRIPE_PRICE_MATRIX_STARTER_ANNUAL', 'stripe-price-matrix-starter-annual', 'latest'],
    [
      'STRIPE_PRICE_MATRIX_BUILDER_MONTHLY',
      'stripe-price-matrix-builder-monthly-2026-08-31',
      '1',
    ],
    ['STRIPE_PRICE_MATRIX_BUILDER_ANNUAL', 'stripe-price-matrix-builder-annual', 'latest'],
    [
      'STRIPE_PRICE_MATRIX_MAX_MONTHLY',
      'stripe-price-matrix-max-monthly-2026-08-31',
      '1',
    ],
    ['STRIPE_PRICE_MATRIX_MAX_ANNUAL', 'stripe-price-matrix-max-annual', 'latest'],
    ['STRIPE_LEGACY_PRICE_CATALOG_JSON', 'stripe-legacy-price-catalog-json', 'latest'],
  ] as const;

  it.each([
    ['core CI', '.github/workflows/ci.yml'],
    ['Docker CI', '.github/workflows/docker-test.yml'],
  ])('runs %s for every non-draft PR head without a label', (_name, path) => {
    const workflow = readFileSync(join(process.cwd(), path), 'utf8');
    expect(workflow).toMatch(/types:\s*\[opened, ready_for_review, synchronize, reopened[^\]]*\]/);
    expect(workflow).not.toMatch(/types:\s*\[[^\]]*labeled/);
    expect(workflow).not.toContain('ready-for-ci');
    expect(workflow).toContain('PR_DRAFT: ${{ github.event.pull_request.draft == true }}');

    const actions = path.endsWith('ci.yml')
      ? ['opened', 'ready_for_review', 'synchronize', 'reopened']
      : ['opened', 'ready_for_review', 'synchronize', 'reopened'];
    for (const action of actions) {
      const ready = runPullRequestChangeDetection(process.cwd(), path, false, { action });
      expect(ready.status, ready.stderr).toBe(0);
      expect(ready.output, action).toContain('should_run=true');
      if (path.endsWith('ci.yml')) expect(ready.output, action).toContain('trigger_requested=true');

      const draft = runPullRequestChangeDetection(process.cwd(), path, true, { action });
      expect(draft.status, draft.stderr).toBe(0);
      expect(draft.output, action).toContain('should_run=false');
      if (path.endsWith('ci.yml')) expect(draft.output, action).toContain('trigger_requested=false');
    }
  });

  it('never reruns core CI on title or body edits', () => {
    const path = '.github/workflows/ci.yml';
    expect(parse(readFileSync(join(process.cwd(), path), 'utf8')).on.pull_request.types)
      .toEqual(['opened', 'ready_for_review', 'synchronize', 'reopened']);
    const metadata = runPullRequestChangeDetection(process.cwd(), path, false, { action: 'edited' });
    expect(metadata.output).toContain('trigger_requested=false');
    const unknown = runPullRequestChangeDetection(process.cwd(), path, false, { action: 'labeled' });
    expect(unknown.output).toContain('trigger_requested=false');
  });

  it('omits the required check only for drafts', () => {
    // A draft cannot merge; leaving the required check absent shows "expected", never red.
    const workflow = parse(readFileSync(join(process.cwd(), '.github/workflows/ci.yml'), 'utf8'));
    const results = workflow.jobs['ci-results'];
    const ignored = "(github.event_name == 'pull_request' && github.event.pull_request.draft == true)";
    expect(results.name).toBe(`\${{ ${ignored} && 'CI Draft (ignored)' || 'CI Results' }}`);
    expect(results.if).toBe(`always() && !${ignored}`);
    expect(results.steps.map(step => step.name)).toEqual(['Summarize required CI jobs']);
  });

  it('runs every main commit to completion and cancels superseded PR heads and branch dispatches', () => {
    const root = process.cwd();
    const concurrency = parse(readFileSync(join(root, '.github/workflows/ci.yml'), 'utf8')).concurrency;
    // Evaluates each `${{ }}` with the given github context; GitHub's ==, !=, && and || on strings match JS here.
    const evaluate = (template: string, github: { event_name: string; ref: string; sha: string }) =>
      template.replace(/\$\{\{\s*([\s\S]*?)\s*\}\}/g, (_, expr: string) => String(Function('github', `return (${expr});`)(github)));
    const run = (event_name: string, ref: string, sha: string) => {
      const github = { event_name, ref, sha };
      return { group: evaluate(concurrency.group, github), cancel: evaluate(concurrency['cancel-in-progress'], github) === 'true' };
    };

    // Every main commit keeps its own group and is never cancelled, whether pushed or dispatched.
    for (const event of ['push', 'workflow_dispatch']) {
      const first = run(event, 'refs/heads/main', 'a'.repeat(40));
      const second = run(event, 'refs/heads/main', 'b'.repeat(40));
      expect(first.group, event).not.toBe(second.group);
      expect(first.cancel || second.cancel, event).toBe(false);
    }
    const queued = run('merge_group', 'refs/heads/gh-readonly-queue/main/pr-1-abc', 'c'.repeat(40));
    expect(queued.group).toBe(`ci-refs/heads/gh-readonly-queue/main/pr-1-abc-${'c'.repeat(40)}`);
    expect(queued.cancel).toBe(false);

    // A newer head of the same PR cancels the older run.
    expect(run('pull_request', 'refs/pull/7/merge', 'a'.repeat(40))).toEqual({ group: 'ci-refs/pull/7/merge-pr', cancel: true });
    expect(run('pull_request', 'refs/pull/7/merge', 'b'.repeat(40)).group).toBe('ci-refs/pull/7/merge-pr');

    // A newer manual run on a branch cancels the older one, at any SHA.
    const branchFirst = run('workflow_dispatch', 'refs/heads/codex/eng495-stack', 'a'.repeat(40));
    const branchSecond = run('workflow_dispatch', 'refs/heads/codex/eng495-stack', 'b'.repeat(40));
    expect(branchFirst).toEqual({ group: 'ci-refs/heads/codex/eng495-stack-dispatch', cancel: true });
    expect(branchSecond).toEqual(branchFirst);
    // Different branches never cancel each other, and a branch dispatch never shares a group with a PR run.
    expect(run('workflow_dispatch', 'refs/heads/other', 'a'.repeat(40)).group).not.toBe(branchFirst.group);
    expect(run('pull_request', 'refs/pull/7/merge', 'a'.repeat(40)).group).not.toBe(branchFirst.group);

    expect(existsSync(join(root, '.github/workflows/ci-supersede.yml'))).toBe(false);
    expect(existsSync(join(root, 'scripts/ci/supersede-main-ci.mjs'))).toBe(false);
  });

  it('exposes a stable aggregate CI result job for branch protection', () => {
    const root = process.cwd();
    const workflow = readFileSync(join(root, '.github/workflows/ci.yml'), 'utf8');

    expect(workflow).toContain('ci-results:');
    const aggregate = parse(workflow).jobs['ci-results'];
    const name = aggregate.name.replace(/^\$\{\{\s*|\s*\}\}$/g, '');
    expect(Function('github', `return (${name});`)({ event_name: 'push', event: {} })).toBe('CI Results');
    expect(workflow).toContain('if: always()');
    expect(aggregate.needs).toEqual(['changes', 'typecheck', 'shell-production-build', 'patterns', 'pr-size', 'react-doctor', 'sync-client', 'agent-sdk-compatibility', 'unit', 'funded-postgres', 'routine-postgres', 'collaboration-postgres', 'funded-host-root', 'support-login-install', 'native-stdout-linux', 'docs-contract', 'os-view-parity', 'e2e', 'mobile-tests', 'mobile-root-tests']);
    expect(workflow).toContain('### CI Results');
    expect(workflow).toContain('needs.typecheck.result');
    expect(workflow).toContain('needs.shell-production-build.result');
    expect(workflow).toContain('needs.patterns.result');
    expect(workflow).toContain('needs.pr-size.result');
    expect(workflow).toContain('needs.react-doctor.result');
    expect(workflow).toContain('needs.sync-client.result');
    expect(workflow).toContain('needs.agent-sdk-compatibility.result');
    expect(workflow).toContain('needs.unit.result');
    expect(workflow).toContain('needs.native-stdout-linux.result');
    expect(workflow).not.toContain('needs.symphony.result');
    expect(workflow).not.toContain('mix test --no-start');
    expect(workflow).toContain('needs.docs-contract.result');
    expect(workflow).toContain('needs.os-view-parity.result');
    expect(workflow).toContain('needs.e2e.result');
    expect(workflow).toContain('"$PATTERNS_RESULT" "$PR_SIZE_RESULT" "$REACT_DOCTOR_RESULT" "$SYNC_CLIENT_RESULT" "$AGENT_SDK_COMPATIBILITY_RESULT" "$UNIT_RESULT" "$FUNDED_POSTGRES_RESULT" "$ROUTINE_POSTGRES_RESULT" "$COLLABORATION_POSTGRES_RESULT" "$FUNDED_HOST_ROOT_RESULT" "$SUPPORT_LOGIN_INSTALL_RESULT" "$NATIVE_STDOUT_LINUX_RESULT" "$DOCS_CONTRACT_RESULT" "$OS_VIEW_PARITY_RESULT"');

    const ciResultsRun = readCiResultsRun(root);
    expect(ciResultsRun).toBeDefined();
    expect(runCiResults(ciResultsRun ?? '', false)).not.toBe(0);
    expect(runCiResults(ciResultsRun ?? '', true)).toBe(0);
    expect(workflow).toContain('Branch protection should require this aggregate job');
  });

  it('diffs main against the commit before the push and wires that range into diff checks', () => {
    const root = process.cwd();
    const workflow = readFileSync(join(root, '.github/workflows/ci.yml'), 'utf8');
    const changesJob = workflow.slice(
      workflow.indexOf('  changes:'),
      workflow.indexOf('\n  typecheck:'),
    );

    const changes = parse(workflow).jobs.changes;
    const checkout = changes.steps.find(step => step.name === 'Checkout with bounded retry');
    const attempts = Number(checkout.env.CHECKOUT_MAX_ATTEMPTS);
    const seconds = Number(checkout.env.CHECKOUT_TIMEOUT_SECONDS);
    const backoff = Number(checkout.env.CHECKOUT_BACKOFF_SECONDS) * attempts * (attempts - 1) / 2;
    const classifier = readFileSync(join(root, 'scripts/ci/changes.mjs'), 'utf8');
    const classifierSeconds = Number(classifier.match(/timeout:\s*(\d+)/)?.[1]) / 1000;
    expect(attempts).toBe(3);
    expect(seconds).toBeGreaterThanOrEqual(120);
    expect(seconds).toBeLessThanOrEqual(180);
    expect(classifierSeconds).toBeGreaterThan(0);
    expect(changes['timeout-minutes'] * 60).toBeGreaterThan(attempts * (seconds + 5) + backoff + classifierSeconds + 60);
    expect(changes['timeout-minutes']).toBeLessThanOrEqual(15);
    expect(checkout.run).toContain('timeout --kill-after=5s');
    expect(checkout.run).not.toContain('--foreground');
    expect(changesJob).toContain('for attempt in $(seq 1 "$CHECKOUT_MAX_ATTEMPTS")');
    expect(changesJob).toContain('Checkout fetch failed after $CHECKOUT_MAX_ATTEMPTS attempts');
    expect(sourceChangeScript).toContain('git fetch --no-tags --depth=1 origin "$GITHUB_BASE_REF"');
    expect(changesJob).not.toContain('uses: actions/checkout@v6');
    expect(changesJob).not.toContain('fetch-depth: 0');
    expect(sourceChangeScript).toContain('git diff --no-renames --name-only "$MAIN_BEFORE" "$GITHUB_SHA"');
    expect(sourceChangeScript).toContain('echo "bootstrap=true" >> "$GITHUB_OUTPUT"');
    expect(workflow).toContain('MAIN_BEFORE: ${{ github.event.before }}');
    expect(workflow).toContain('base_sha: ${{ steps.changed.outputs.base_sha }}');
    expect(workflow).toContain('COVERAGE_BASE_SHA: ${{ needs.changes.outputs.base_sha }}');
    expect(workflow).toContain('COVERAGE_BOOTSTRAP: ${{ needs.changes.outputs.bootstrap }}');
    expect(workflow).toContain('if [ "$COVERAGE_BOOTSTRAP" = "true" ]; then');
    expect(workflow).toContain('BEFORE="$COVERAGE_BASE_SHA"');
  });

  it('recovers when the first change-detection checkout fetch fails transiently', () => {
    const root = process.cwd();
    const checkoutRun = readChangeDetectionCheckoutRun(root);
    expect(checkoutRun).toBeTypeOf('string');

    const result = runChangeDetectionCheckout(checkoutRun ?? 'exit 1', 1);

    expect(result.status, result.stderr).toBe(0);
    expect(result.attempts).toBe('2');
    expect(result.checkoutCompleted).toBe(true);
    expect(result.stdout).toContain('Checkout fetch attempt 1/3');
    expect(result.stdout).toContain('Checkout fetch attempt 2/3');
  });

  it('rejects a checkout at another commit even when every fetch succeeds', () => {
    const checkoutRun = readChangeDetectionCheckoutRun(process.cwd());
    expect(checkoutRun).toBeTypeOf('string');
    const result = runChangeDetectionCheckout(checkoutRun ?? 'exit 1', 0, 'f'.repeat(40));
    expect(result.status).toBe(1);
    expect(result.attempts).toBe('3');
    expect(result.checkoutCompleted).toBe(true);
    expect(result.stdout).toContain('Checkout fetch failed after 3 attempts');
  });

  it('fails change detection after the bounded checkout attempts are exhausted', () => {
    const root = process.cwd();
    const checkoutRun = readChangeDetectionCheckoutRun(root);
    expect(checkoutRun).toBeTypeOf('string');

    const result = runChangeDetectionCheckout(checkoutRun ?? 'exit 1', -1);

    expect(result.status).toBe(1);
    expect(result.attempts).toBe('3');
    expect(result.checkoutCompleted).toBe(false);
    expect(result.stdout).toContain('Checkout fetch attempt 3/3');
    expect(result.stdout).toContain('Checkout fetch failed after 3 attempts');
  });

  it('runs lightweight docs contract tests for docs-only CI changes', () => {
    const root = process.cwd();
    const workflow = readFileSync(join(root, '.github/workflows/ci.yml'), 'utf8');
    const readme = readFileSync(join(root, '.github/workflows/README.md'), 'utf8');

    expect(workflow).toContain('docs-contract:');
    expect(workflow).toContain('name: Docs Contract Tests');
    expect(workflow).toContain("docs_contract_tests: ${{ steps.superseded.outputs.stale == 'true' && 'false' || steps.changed.outputs.docs_contract_tests }}");
    expect(workflow).toContain("if: needs.changes.outputs.docs_contract_tests == 'true'");
    expect(workflow).toContain('pnpm exec vitest run tests/repository/site-extraction.test.ts');
    expect(workflow).toContain('| Docs Contract Tests | $DOCS_CONTRACT_RESULT |');
    expect(readme).toContain('- `Docs Contract Tests`');
    expect(readme).toContain('Docs-only changes still run targeted docs contract tests');
  });

  it('builds and requires the MAT-335 Desktop regression in the E2E job', () => {
    const root = process.cwd();
    const workflow = readFileSync(join(root, '.github/workflows/ci.yml'), 'utf8');

    expect(workflow).toContain('name: Build Desktop for Electron E2E');
    expect(workflow).toContain('run: GITHUB_SHA="$DESKTOP_SOURCE_SHA" bun run build:desktop');
    expect(workflow).toContain('name: Run required MAT-335 Desktop regression');
    expect(workflow).toContain('MATRIX_DESKTOP_E2E_REQUIRED: "1"');
    expect(workflow).toContain(
      'xvfb-run --auto-servernum bun run test:e2e:run -- tests/e2e/desktop/project-folder-picker-layout.e2e.test.ts',
    );
  });

  it('requires Chat input E2E after the Electron build under a virtual display', () => {
    const workflow = parse(readFileSync(join(process.cwd(), '.github/workflows/ci.yml'), 'utf8'));
    const steps = workflow.jobs.e2e.steps;
    const build = steps.findIndex((step: { name?: string }) => step.name === 'Build Desktop for Electron E2E');
    const input = steps.findIndex((step: { name?: string }) => step.name === 'Run required Desktop Chat input regression');
    expect(input).toBeGreaterThan(build);
    expect(steps[input].env.MATRIX_DESKTOP_E2E_REQUIRED).toBe('1');
    expect(steps[input].run).toBe('xvfb-run --auto-servernum bun run test:e2e:run -- tests/e2e/desktop/canonical-input.e2e.test.ts');
  });

  it('requires download E2E after the Electron build under a virtual display', () => {
    const workflow = parse(readFileSync(join(process.cwd(), '.github/workflows/ci.yml'), 'utf8'));
    const steps = workflow.jobs.e2e.steps;
    const build = steps.findIndex((step: { run?: string }) => step.run === 'GITHUB_SHA="$DESKTOP_SOURCE_SHA" bun run build:desktop');
    const download = steps.findIndex((step: { run?: string }) => step.run === 'xvfb-run --auto-servernum bun run test:e2e:run -- tests/e2e/desktop/file-download.e2e.test.ts');
    expect(build).toBeGreaterThanOrEqual(0);
    expect(download).toBeGreaterThan(build);
    expect(steps[download].env.MATRIX_DESKTOP_E2E_REQUIRED).toBe('1');
  });

  it('documents workflow ownership and required checks', () => {
    const root = process.cwd();
    const readme = readFileSync(join(root, '.github/workflows/README.md'), 'utf8');

    expect(readme).toContain('# GitHub Actions Workflows');
    expect(readme).toContain('CI Results');
    expect(readme).toContain('branch protection');
    expect(readme).toContain('Host Bundle Release');
    expect(readme).toContain('host bundle release tests are blocking');
    expect(readme).toContain('React Doctor');
    expect(readme).toContain('Docs Contract Tests');
    expect(readme).toContain('Main plans\nagainst the commit before the push');
    expect(readme).not.toContain('ci-supersede.yml');
    expect(readme).toMatch(/newer merge never cancels or delays an\s+older commit's run/);
    expect(readme).toContain('Screenshot workflow removed');
  });

  it('ships customer runtime bundles without publishing legacy Docker images', () => {
    const root = process.cwd();
    const workflowsDirectory = join(root, '.github/workflows');
    const workflowReadme = readFileSync(join(workflowsDirectory, 'README.md'), 'utf8');
    const releaseDocs = readFileSync(join(root, 'docs/dev/releases.md'), 'utf8');
    const datedUpgradeGuide = readFileSync(
      join(root, 'docs/dev/upgrade-2026-04-02.md'),
      'utf8',
    );
    const contributorGuide = readFileSync(join(root, 'CONTRIBUTING.md'), 'utf8');
    const orchestrator = readFileSync(join(root, 'packages/platform/src/orchestrator.ts'), 'utf8');
    const platformCompose = readFileSync(join(root, 'distro/docker-compose.platform.yml'), 'utf8');
    const deployStatusCommand = readFileSync(
      join(root, '.claude/commands/deploy-status.md'),
      'utf8',
    );
    const releaseCommand = readFileSync(join(root, '.claude/commands/release.md'), 'utf8');
    const workflowSources = readdirSync(workflowsDirectory)
      .filter((fileName) => fileName.endsWith('.yml') || fileName.endsWith('.yaml'))
      .map((fileName) => readFileSync(join(workflowsDirectory, fileName), 'utf8'));

    expect(existsSync(join(workflowsDirectory, 'docker.yml'))).toBe(false);
    expect(existsSync(join(workflowsDirectory, 'host-bundle-release.yml'))).toBe(true);
    // The legacy /ship command pushed straight to main and clashes with Claude Code's built-in /ship.
    expect(existsSync(join(root, '.claude/commands/ship.md'))).toBe(false);
    expect(workflowReadme).toContain('Matrix OS does not publish customer runtime Docker images');
    expect(workflowReadme).toContain('Docker remains supported for local development and CI validation only');
    expect(workflowReadme).not.toContain('| `docker.yml`');
    expect(releaseDocs).toContain('## Release Artifact Inventory');
    expect(releaseDocs).toContain('VPS host bundle');
    expect(releaseDocs).toContain('Platform service image');
    expect(releaseDocs).toContain('Mobile native builds');
    expect(releaseDocs).toContain('Mobile OTA update');
    expect(releaseDocs).toContain('Desktop installers and OTA metadata');
    expect(releaseDocs).toContain('`@finnaai/matrix` CLI');
    expect(datedUpgradeGuide).toContain('procedure is retired');
    expect(datedUpgradeGuide).toContain('[Release Process](releases.md)');
    expect(orchestrator).toContain("image = 'matrixos-user:local'");
    expect(platformCompose).toContain(
      'PLATFORM_IMAGE=${PLATFORM_IMAGE:-matrixos-user:local}',
    );
    expect(platformCompose).toContain('image: matrixos-user:local');
    expect(platformCompose).not.toContain(
      'image: ${PLATFORM_IMAGE:-matrixos-user:local}',
    );
    expect(contributorGuide).toContain('| Host bundle | `host-bundle-release.yml`');
    expect(contributorGuide).toContain('| Platform | `platform-cloud-run.yml`');
    expect(contributorGuide).toContain('Customer releases are VPS-native host bundles');
    expect(deployStatusCommand).toContain('host-bundle-release.yml');
    expect(deployStatusCommand).toContain('platform-cloud-run.yml');
    expect(releaseCommand).toContain('host-bundle-release.yml');

    for (const activeSource of [
      contributorGuide,
      datedUpgradeGuide,
      orchestrator,
      platformCompose,
      deployStatusCommand,
      releaseCommand,
    ]) {
      expect(activeSource).not.toContain('ghcr.io/hamedmp/matrix-os');
      expect(activeSource).not.toContain('docker.yml');
    }

    for (const workflow of workflowSources) {
      expect(workflow).not.toContain('ghcr.io/hamedmp/matrix-os');
      expect(workflow).not.toMatch(/packages:\s*write/);
    }
  });

  it('reuses one Docker test image artifact across scenario jobs', () => {
    const root = process.cwd();
    const workflow = readFileSync(join(root, '.github/workflows/docker-test.yml'), 'utf8');

    expect(workflow).toContain('name: Upload Docker image artifact');
    expect(workflow).toContain('name: Download Docker image artifact');
    expect(workflow).toMatch(/^\s+uses: actions\/download-artifact@v[78]\s*$/m);
    expect(workflow).not.toMatch(/uses: actions\/download-artifact@v[123](?:\s|$)/);
    expect(workflow).toContain('outputs: type=docker,dest=${{ runner.temp }}/matrix-os-dev-ci.tar');
    expect(workflow).toContain('gzip -1 < "$RUNNER_TEMP/matrix-os-dev-ci.tar" > "$RUNNER_TEMP/matrix-os-dev-ci.tar.gz"');
    expect(workflow).toContain('rm "$RUNNER_TEMP/matrix-os-dev-ci.tar"');
    expect(workflow).toContain('test "$(stat -c%s "$RUNNER_TEMP/matrix-os-dev-ci.tar.gz")" -gt 1000000');
    expect(workflow).toContain('gzip -t "$RUNNER_TEMP/matrix-os-dev-ci.tar.gz"');
    expect(workflow).toContain('gzip -t "$RUNNER_TEMP/matrix-docker-image/matrix-os-dev-ci.tar.gz"');
    expect(workflow).toContain('gzip -dc "$RUNNER_TEMP/matrix-docker-image/matrix-os-dev-ci.tar.gz" | docker load');
    expect(workflow).not.toContain('docker save matrix-os-dev:ci | gzip -1');

    const dockerBuildActionUses = workflow.match(/uses: docker\/build-push-action@v7/g) ?? [];
    expect(dockerBuildActionUses).toHaveLength(1);
  });

  it('keeps Docker push checks green while reserving smoke execution for pull requests', () => {
    const root = process.cwd();
    const workflow = readFileSync(join(root, '.github/workflows/docker-test.yml'), 'utf8');
    const smokeHeader = workflow.match(/docker-smoke:[\s\S]*?steps:/)?.[0] ?? '';

    expect(workflow).toContain('name: Docker Smoke Test');
    expect(smokeHeader).toContain("if: needs.changes.outputs.should_run == 'true'");
    expect(smokeHeader).not.toContain("if: needs.changes.outputs.should_run == 'true' && github.event_name == 'pull_request'");
    expect(workflow).toContain('name: Record push coverage');
    expect(workflow).toContain('Full Docker scenario matrix covers push runs; PR smoke runs only on pull_request events.');
  });

  it('routes PR and main Docker checks through the tested relevance classifier', () => {
    const root = process.cwd();
    const workflow = readFileSync(join(root, '.github/workflows/docker-test.yml'), 'utf8');
    const readme = readFileSync(join(root, '.github/workflows/README.md'), 'utf8');

    expect(workflow).toContain('node scripts/ci/docker-relevance.mjs');
    expect(workflow).toContain('--base "origin/$GITHUB_BASE_REF"');
    expect(workflow).toContain('--head "$GITHUB_SHA"');
    expect(workflow).toContain('--commit "$GITHUB_SHA"');
    expect(workflow).toContain('--format github >> "$GITHUB_OUTPUT"');
    expect(workflow).toContain('[ "$GITHUB_EVENT_NAME" = "merge_group" ]');
    expect(workflow).toContain('[ "$GITHUB_EVENT_NAME" = "schedule" ]');
    expect(workflow).toContain('[ "$GITHUB_EVENT_NAME" = "workflow_dispatch" ]');
    expect(workflow).not.toContain('case "$file" in');
    expect(readme).toContain('scripts/ci/docker-relevance.mjs');
    expect(readme).toMatch(/merge\s+queue, nightly, and manual runs remain comprehensive/);
  });

  it('gives Docker scenario jobs enough timeout for slow artifact transfer before tests start', () => {
    const root = process.cwd();
    const workflow = readFileSync(join(root, '.github/workflows/docker-test.yml'), 'utf8');
    const scenariosHeader = workflow.match(/docker-scenarios:[\s\S]*?strategy:/)?.[0] ?? '';

    expect(workflow).toContain('docker-scenarios:');
    expect(scenariosHeader).toContain('timeout-minutes: 45');
    expect(scenariosHeader).not.toContain('timeout-minutes: 20');
  });

  it('retries Docker compose image pulls before scenario startup', () => {
    const root = process.cwd();
    const harness = readFileSync(join(root, 'scripts/docker-test/lib.sh'), 'utf8');
    const scenarioScripts = [
      'fresh-install.sh',
      'upgrade.sh',
      'customized-files.sh',
      'channels.sh',
      'recovery.sh',
    ];

    expect(harness).toContain('pull_compose_images()');
    expect(harness).toContain('DOCKER_PULL_ATTEMPTS');
    expect(harness).toContain('docker compose');
    expect(harness).toContain('pull --quiet --ignore-buildable');

    for (const scriptName of scenarioScripts) {
      const scenario = readFileSync(join(root, 'scripts/docker-test', scriptName), 'utf8');
      const firstStartup = scenario.indexOf('$COMPOSE up $COMPOSE_UP_FLAGS -d dev');

      expect(firstStartup).toBeGreaterThan(0);
      expect(scenario.slice(0, firstStartup)).toContain('pull_compose_images');
    }
  });

  it('runs sync-client CI only on the supported Node 20 runtime', () => {
    const root = process.cwd();
    const workflow = readFileSync(join(root, '.github/workflows/ci.yml'), 'utf8');
    const readme = readFileSync(join(root, '.github/workflows/README.md'), 'utf8');

    expect(workflow).toContain('name: Sync Client Package');
    expect(workflow).toContain('node-version: 20');
    expect(workflow).not.toContain('matrix:\n        node: [20, 24]');
    expect(workflow).not.toContain('Sync Client Package (Node 20/24)');
    expect(readme).toContain('Sync Client Package (Node 20)');
    expect(readme).not.toContain('Sync Client Package (Node 20/24)');
  });

  it('uses Node 24 and tokenless OIDC for dedicated CLI publication', () => {
    const root = process.cwd();
    const cliReleaseWorkflow = readFileSync(join(root, '.github/workflows/cli-release.yml'), 'utf8');

    const packageJob = cliReleaseWorkflow.match(/  package:\n[\s\S]*?\n  publish:/)?.[0] ?? '';
    const publishJob = cliReleaseWorkflow.match(/  publish:\n[\s\S]*?\n  build-binaries:/)?.[0] ?? '';
    expect(packageJob).toContain('permissions:\n      contents: read');
    expect(packageJob).not.toContain('id-token: write');
    expect(packageJob).toContain('uses: actions/upload-artifact@v7');
    expect(packageJob).toContain('path: ${{ steps.pack.outputs.tarball }}');
    expect(publishJob).toContain('permissions:\n      contents: read\n      id-token: write');
    expect(publishJob).toMatch(/^\s+uses: actions\/download-artifact@v[78]\s*$/m);
    expect(publishJob).toContain('uses: actions/setup-node@v7');
    expect(publishJob).toContain('node-version: 24');
    expect(publishJob).toContain('package-manager-cache: false');
    expect(publishJob).not.toContain('registry-url:');
    expect(publishJob).toContain('npm CLI 11.5.1 or newer is required for trusted publishing');
    expect(packageJob).toContain('manual CLI releases must run from refs/heads/main');
    expect(publishJob).toContain('EXPECTED_NAME: "@finnaai/matrix"');
    expect(publishJob).toContain('EXPECTED_VERSION: ${{ needs.package.outputs.version }}');
    expect(publishJob).toContain('tar -xOf "$TARBALL" package/package.json');
    expect(publishJob).toContain('unexpected npm tarball identity');
    expect(publishJob).toContain('npm publish "${TARBALLS[0]}" --provenance --access public');
    expect(publishJob).not.toContain('NODE_AUTH_TOKEN');
    expect(publishJob).not.toContain('secrets.NPM_TOKEN');
    expect(cliReleaseWorkflow).not.toMatch(/^permissions:\n(?:  .+\n)*  id-token: write/m);

    const parsed = parse(cliReleaseWorkflow) as {
      jobs?: { publish?: { steps?: Array<{ name?: string; run?: string }> } };
    };
    const versionGuard = parsed.jobs?.publish?.steps?.find(
      (step) => step.name === 'Verify npm trusted-publishing support',
    )?.run;
    expect(versionGuard).toBeDefined();
    const script = versionGuard?.match(/node -e '([\s\S]*?)' "\$NPM_VERSION"/)?.[1];
    expect(script).toBeDefined();
    expect(spawnSync(process.execPath, ['-e', script ?? '', '11.5.0']).status).not.toBe(0);
    expect(spawnSync(process.execPath, ['-e', script ?? '', '11.5.1']).status).toBe(0);
    expect(spawnSync(process.execPath, ['-e', script ?? '', '12.0.0']).status).toBe(0);
  });

  it('publishes the installable CLI from cli-v tags without requiring manual inputs', () => {
    const root = process.cwd();
    const workflow = readFileSync(join(root, '.github/workflows/cli-release.yml'), 'utf8');

    expect(workflow).toContain("group: cli-release-${{ github.ref_type == 'tag' && github.ref_name || format('cli-v{0}', inputs.version) }}");
    expect(workflow).not.toContain("group: cli-release-${{ github.ref_type == 'tag' && github.ref_name || inputs.version }}");
    expect(workflow).toContain('tags:\n      - "cli-v*"');
    expect(workflow).toContain('if [ "$GITHUB_REF_TYPE" = "tag" ]; then');
    expect(workflow).toContain('VERSION="${GITHUB_REF_NAME#cli-v}"');
    expect(workflow).toContain("if: ${{ github.event_name == 'push' || inputs.update_homebrew }}");
    expect(workflow).toContain('if [ "$GITHUB_REF_TYPE" != "tag" ] && git ls-remote --exit-code --tags origin "refs/tags/cli-v${VERSION}"');
  });

  it('uses compatible artifact actions in CLI release workflows', () => {
    const root = process.cwd();
    const cliReleaseWorkflow = readFileSync(join(root, '.github/workflows/cli-release.yml'), 'utf8');
    const releaseWorkflow = readFileSync(join(root, '.github/workflows/release.yml'), 'utf8');

    for (const workflow of [cliReleaseWorkflow, releaseWorkflow]) {
      expect(workflow).toContain('uses: actions/upload-artifact@v7');
      expect(workflow).toMatch(/^\s+uses: actions\/download-artifact@v[78]\s*$/m);
      expect(workflow).not.toContain('uses: actions/upload-artifact@v4');
      expect(workflow).not.toMatch(/uses: actions\/download-artifact@v[123](?:\s|$)/);
    }
  });

  it('builds standalone CLI assets before publishing npm in the manual release workflow', () => {
    const root = process.cwd();
    const workflow = readFileSync(join(root, '.github/workflows/release.yml'), 'utf8');

    expect(workflow).toContain('publish-npm:\n    name: Publish npm\n    needs: [test, build-macos, build-binaries]');
    expect(workflow).toContain('build-binaries:\n    name: Build standalone binaries\n    needs: test');
    expect(workflow).not.toContain('build-binaries:\n    name: Build standalone binaries\n    needs: publish-npm');
  });

  it('wires every required Stripe price secret into platform Cloud Run', () => {
    const root = process.cwd();
    const workflow = readFileSync(join(root, '.github/workflows/platform-cloud-run.yml'), 'utf8');

    for (const [envName, secretName, secretVersion] of stripePriceSecrets) {
      expect(workflow).toContain(`${envName}=${secretName}:${secretVersion}`);
      expect(workflow).toContain(`${envName}=${secretName}`);
    }

    expect(workflow).toContain('required_stripe_price_secret_bindings=(');
    expect(workflow).toContain('.valueFrom.secretKeyRef.name // empty');
    expect(workflow).toContain('.valueFrom.secretKeyRef.key // empty');
  });

  it('wires the isolated legacy Stripe catalog into platform previews', () => {
    const root = process.cwd();
    const workflow = readFileSync(join(root, '.github/workflows/preview-platform.yml'), 'utf8');

    expect(workflow).toContain(
      'STRIPE_LEGACY_PRICE_CATALOG_JSON=stripe-legacy-price-catalog-json-test:latest',
    );
    expect(workflow).not.toContain(
      'STRIPE_LEGACY_PRICE_CATALOG_JSON=stripe-legacy-price-catalog-json:latest',
    );
  });

  it('builds platform previews with the real Clerk key and preview origin', () => {
    const root = process.cwd();
    const workflow = readFileSync(join(root, '.github/workflows/preview-platform.yml'), 'utf8');

    expect(workflow).toContain(
      'NEXT_PUBLIC_CLERK_PUBLISHABLE_KEY: ${{ secrets.NEXT_PUBLIC_CLERK_PUBLISHABLE_KEY }}',
    );
    expect(workflow).toContain(
      "PREVIEW_PUBLIC_URL: ${{ vars.PREVIEW_PUBLIC_URL || 'https://preview.matrix-os.com' }}",
    );
    expect(workflow).toContain('NEXT_PUBLIC_CLERK_PUBLISHABLE_KEY is required.');
    expect(workflow).toContain(
      '_NEXT_PUBLIC_CLERK_PUBLISHABLE_KEY=$NEXT_PUBLIC_CLERK_PUBLISHABLE_KEY',
    );
    expect(workflow).toContain('_NEXT_PUBLIC_MATRIX_APP_URL=$PREVIEW_PUBLIC_URL');
  });

  it('deploys the card-trial rollout flag and verifies every trial lifecycle webhook', () => {
    const root = process.cwd();
    const production = readFileSync(join(root, '.github/workflows/platform-cloud-run.yml'), 'utf8');
    const preview = readFileSync(join(root, '.github/workflows/preview-platform.yml'), 'utf8');

    expect(production).toContain("MATRIX_CARD_TRIALS_ENABLED: ${{ vars.MATRIX_CARD_TRIALS_ENABLED || 'true' }}");
    expect(production).toContain('MATRIX_CARD_TRIALS_ENABLED=${MATRIX_CARD_TRIALS_ENABLED}');
    expect(production).toContain("MATRIX_CARD_TRIAL_DAYS: ${{ vars.MATRIX_CARD_TRIAL_DAYS || '3' }}");
    expect(production).toContain('MATRIX_CARD_TRIAL_DAYS=${MATRIX_CARD_TRIAL_DAYS}');
    expect(production).toContain('MATRIX_CARD_TRIAL_DAYS must be an integer from 1 to 30.');
    expect(production).toContain('[[ "$MATRIX_CARD_TRIAL_DAYS" =~ ^(0*[1-9]|0*[12][0-9]|0*30)$ ]]');
    expect(production).not.toContain('10#$MATRIX_CARD_TRIAL_DAYS');
    expect(preview).toContain("MATRIX_CARD_TRIALS_ENABLED: ${{ vars.MATRIX_CARD_TRIALS_ENABLED || 'true' }}");
    expect(preview).toContain('MATRIX_CARD_TRIALS_ENABLED=${MATRIX_CARD_TRIALS_ENABLED}');
    expect(preview).toContain("MATRIX_CARD_TRIAL_DAYS: ${{ vars.MATRIX_CARD_TRIAL_DAYS || '3' }}");
    expect(preview).toContain('MATRIX_CARD_TRIAL_DAYS=${MATRIX_CARD_TRIAL_DAYS}');
    expect(preview).toContain('MATRIX_CARD_TRIAL_DAYS must be an integer from 1 to 30.');
    expect(preview).toContain('[[ "$MATRIX_CARD_TRIAL_DAYS" =~ ^(0*[1-9]|0*[12][0-9]|0*30)$ ]]');
    expect(preview).not.toContain('10#$MATRIX_CARD_TRIAL_DAYS');
    expect(preview).toContain('MATRIX_CARD_TRIALS_ENABLED must be true or false.');
    for (const eventType of [
      'customer.subscription.trial_will_end',
      'invoice.paid',
      'invoice.payment_failed',
    ]) {
      expect(production).toContain(eventType);
    }
  });

  it('durably deploys count-only prebilling and removes legacy cost settings', () => {
    const root = process.cwd();
    const production = readFileSync(join(root, '.github/workflows/platform-cloud-run.yml'), 'utf8');

    expect(production).toContain("MATRIX_PREBILLING_PROVISIONING_ENABLED: 'true'");
    expect(production).toContain("MATRIX_PREBILLING_PROVISIONING_ROLLOUT_PERCENT: '100'");
    expect(production).toContain("MATRIX_PREBILLING_PROVISIONING_MAX_ACTIVE: ${{ vars.MATRIX_PREBILLING_PROVISIONING_MAX_ACTIVE || '4' }}");
    for (const name of [
      'MATRIX_PREBILLING_PROVISIONING_ENABLED',
      'MATRIX_PREBILLING_PROVISIONING_ROLLOUT_PERCENT',
      'MATRIX_PREBILLING_PROVISIONING_MAX_ACTIVE',
    ]) {
      expect(production).toContain(`${name}=\${${name}}`);
    }
    expect(production).not.toContain('MATRIX_PREBILLING_PROVISIONING_MAX_HOURLY_COST_MICROS=${MATRIX_PREBILLING_PROVISIONING_MAX_HOURLY_COST_MICROS}');
    expect(production).not.toContain('MATRIX_PREBILLING_PROVISIONING_COSTS=${MATRIX_PREBILLING_PROVISIONING_COSTS}');
    expect(production).toContain('legacy_prebilling_env=(');
    expect(production).toContain('deployed prebilling contract still contains legacy setting');
    expect(production).toContain('Verify deployed provisioning contract');
    expect(production).toContain('provisioning deployment contract is missing');
  });

  it('keeps count-only prebilling enabled without a prebuilt rollback drain path', () => {
    const root = process.cwd();
    const production = readFileSync(join(root, '.github/workflows/platform-cloud-run.yml'), 'utf8');

    expect(production).not.toContain('prebilling_rollback_drain');
    expect(production).not.toContain('PREBILLING_ROLLBACK_DRAIN');
    expect(production).not.toContain('Rollback drain requires a promoted production deployment.');
    expect(production).toContain("MATRIX_PREBILLING_PROVISIONING_ENABLED: 'true'");
    expect(production).toContain('MATRIX_PREBILLING_PROVISIONING_ENABLED=true');
    expect(production).toContain('MATRIX_PREBILLING_PROVISIONING_ROLLOUT_PERCENT=100');
    expect(production).toContain('--to-revisions "$PRODUCTION_REVISION=100"');
  });

  it('binds production customer provisioning to the stable host-bundle channel', () => {
    const root = process.cwd();
    const production = readFileSync(join(root, '.github/workflows/platform-cloud-run.yml'), 'utf8');
    const candidateContract = production.slice(
      production.indexOf('      - name: Verify deployed provisioning contract'),
      production.indexOf('      - name: Smoke candidate revision'),
    );
    const productionContract = production.slice(
      production.indexOf('      - name: Verify production provisioning contract'),
      production.indexOf('      - name: Promote revision'),
    );

    expect(production).toContain("CUSTOMER_VPS_IMAGE_VERSION: 'stable'");
    expect(production).not.toContain('CUSTOMER_VPS_IMAGE_VERSION: ${{ vars.CUSTOMER_VPS_IMAGE_VERSION }}');
    expect(production).toContain('CUSTOMER_VPS_IMAGE_VERSION=${CUSTOMER_VPS_IMAGE_VERSION}');
    expect(candidateContract).toContain('CUSTOMER_VPS_IMAGE_VERSION');
    expect(productionContract).toContain('"CUSTOMER_VPS_IMAGE_VERSION=stable"');
    expect(production).toContain('channels/${CUSTOMER_VPS_IMAGE_VERSION}.json');
    expect(production).not.toContain('channels/dev.json');
  });

  it('preflights and binds distinct golden snapshot operator secrets for platform revisions', () => {
    const root = process.cwd();
    const production = readFileSync(join(root, '.github/workflows/platform-cloud-run.yml'), 'utf8');
    const preview = readFileSync(join(root, '.github/workflows/preview-platform.yml'), 'utf8');

    expect(production).toContain('Verify golden snapshot operator secret');
    expect(production).toContain('GOLDEN_SNAPSHOT_OPERATOR_SECRET=golden-snapshot-operator-secret:latest');
    expect(production).toContain('gcloud secrets versions access latest --secret "$snapshot_operator_secret_name"');
    expect(production).toContain('roles/secretmanager.secretAccessor');

    expect(preview).toContain('Verify preview golden snapshot operator secret');
    expect(preview).toContain('GOLDEN_SNAPSHOT_OPERATOR_SECRET=golden-snapshot-operator-secret-preview:latest');
    expect(preview).toContain('gcloud secrets versions access latest --secret "$snapshot_operator_secret_name"');
    expect(preview).toContain('roles/secretmanager.secretAccessor');
  });

  it('does not require add-on prices or focused portal configurations for platform deployment', () => {
    const root = process.cwd();
    const workflow = readFileSync(join(root, '.github/workflows/platform-cloud-run.yml'), 'utf8');

    expect(workflow).toContain('required_billing_secrets=(');
    expect(workflow).not.toContain('STRIPE_PRICE_EXTRA_RUNTIME');
    expect(workflow).not.toContain('STRIPE_PORTAL_CONFIGURATION_EXTRA_RUNTIME');
    expect(workflow).not.toContain('PORTAL_CONFIGURATION_SECRET_BINDINGS');
  });

  it('preflights and mounts Reddit conversion attribution in platform Cloud Run', () => {
    const root = process.cwd();
    const workflow = readFileSync(join(root, '.github/workflows/platform-cloud-run.yml'), 'utf8');

    expect(workflow).toContain('Verify Reddit Conversions API secret');
    expect(workflow).toContain('REDDIT_PIXEL_ID=a2_jo0odxapssmi');
    expect(workflow).toContain('REDDIT_CONVERSIONS_ACCESS_TOKEN=reddit-conversions-access-token:latest');
    expect(workflow).toContain('roles/secretmanager.secretAccessor');
  });

  it('wires Pipedream integration secrets into platform Cloud Run', () => {
    const root = process.cwd();
    const workflow = readFileSync(join(root, '.github/workflows/platform-cloud-run.yml'), 'utf8');

    expect(workflow).toContain('Verify Pipedream integration secrets');
    expect(workflow).toContain('PIPEDREAM_CLIENT_ID=pipedream-client-id:latest');
    expect(workflow).toContain('PIPEDREAM_CLIENT_SECRET=pipedream-client-secret:latest');
    expect(workflow).toContain('PIPEDREAM_PROJECT_ID=pipedream-project-id:latest');
    expect(workflow).toContain('PIPEDREAM_ENVIRONMENT=pipedream-environment:latest');
    expect(workflow).not.toContain('PIPEDREAM_WEBHOOK_SECRET=pipedream-webhook-secret:latest');
    expect(workflow).toContain('required_pipedream_secrets=(');
    expect(workflow).toContain('pipedream_secret_tmpfile="$(mktemp)"');
  });

  it('preflights, mounts, and smokes the dedicated recruiting ATS dependencies', () => {
    const root = process.cwd();
    const workflow = readFileSync(join(root, '.github/workflows/platform-cloud-run.yml'), 'utf8');

    expect(workflow).toContain('ATS_BOOKING_BASE_URL: ${{ vars.ATS_BOOKING_BASE_URL }}');
    expect(workflow).toContain('ATS_BOOKING_BASE_URL=${ATS_BOOKING_BASE_URL}');
    expect(workflow).toContain('Verify recruiting ATS secrets');
    expect(workflow).toContain('ATS_DATABASE_URL=ats-database-url');
    expect(workflow).toContain('ATS_INGEST_SECRET=ats-ingest-secret');
    expect(workflow).toContain('ATS_ADMIN_SECRET=ats-admin-secret');
    expect(workflow).toContain('ATS_DATABASE_URL=ats-database-url:latest');
    expect(workflow).toContain('ATS_INGEST_SECRET=ats-ingest-secret:latest');
    expect(workflow).toContain('ATS_ADMIN_SECRET=ats-admin-secret:latest');
    expect(workflow).toContain('ats_secret_tmpfile="$(mktemp)"');
    expect(workflow).toContain('ATS ingest smoke');
    expect(workflow).toContain('/api/ats/applications');
    expect(workflow).toContain(".error == \"Invalid application\" and keys == [\"error\"]");
    expect(workflow).toContain('ATS admin database smoke');
    expect(workflow).toContain('/api/ats/admin/applications');
  });

  it('preflights billing price secrets before deploying platform Cloud Run', () => {
    const root = process.cwd();
    const workflow = readFileSync(join(root, '.github/workflows/platform-cloud-run.yml'), 'utf8');

    expect(workflow).toContain('Verify Stripe billing secrets');
    expect(workflow).toContain('gcloud secrets describe "$secret_name"');
    expect(workflow).toContain('billing_secret_tmpfile="$(mktemp)"');
    expect(workflow).toContain('gcloud secrets versions access latest --secret "$secret_name"');
    expect(workflow).toContain('roles/secretmanager.secretAccessor');
    expect(workflow).toContain('CLOUD_RUN_SERVICE_ACCOUNT');
  });

  it('preflights the Stripe webhook lifecycle contract before production deployment', () => {
    const root = process.cwd();
    const workflow = readFileSync(join(root, '.github/workflows/platform-cloud-run.yml'), 'utf8');

    expect(workflow).toContain('Verify Stripe webhook lifecycle events');
    expect(workflow).toContain('checkout.session.completed');
    expect(workflow).toContain('checkout.session.expired');
    expect(workflow).toContain('/billing/webhooks/stripe');
    expect(workflow).toContain('https://api.stripe.com/v1/webhook_endpoints');
    expect(workflow).toContain('stripe-secret-key');
    expect(workflow).toContain('has_more');
    expect(workflow).toContain('starting_after');
  });

  it('keeps production platform Cloud Run warm while allowing staging to scale to zero', () => {
    const root = process.cwd();
    const workflow = readFileSync(join(root, '.github/workflows/platform-cloud-run.yml'), 'utf8');

    expect(workflow).toContain('DEPLOY_ENVIRONMENT: ${{ github.event_name == \'workflow_dispatch\' && inputs.environment || \'production\' }}');
    expect(workflow).toContain('min_instances=0');
    expect(workflow).toContain('if [ "$DEPLOY_ENVIRONMENT" = "production" ]; then');
    expect(workflow).toContain('min_instances=1');
    expect(workflow).toContain('--min-instances "$min_instances"');
  });

  it('labels every platform revision with the exact deployed source SHA', () => {
    const root = process.cwd();
    const workflow = readFileSync(join(root, '.github/workflows/platform-cloud-run.yml'), 'utf8');
    const candidateDeploy = workflow.match(
      /- name: Deploy tagged revision[\s\S]*?- name: Verify deployed provisioning contract/,
    )?.[0] ?? '';
    const productionDeploy = workflow.match(
      /- name: Deploy production-role revision[\s\S]*?- name: Verify production provisioning contract/,
    )?.[0] ?? '';

    expect(candidateDeploy).toContain('--labels "matrix-source-sha=${GITHUB_SHA}"');
    expect(productionDeploy).toContain('--labels "matrix-source-sha=${GITHUB_SHA}"');
    expect(workflow).toContain('candidate source label is $actual_source_sha, expected $GITHUB_SHA');
    expect(workflow).toContain('production source label is $actual_source_sha, expected $GITHUB_SHA');
  });

  it('keeps production web replicas free of workers and gives the dedicated worker CPU', () => {
    const root = process.cwd();
    const workflow = readFileSync(join(root, '.github/workflows/platform-cloud-run.yml'), 'utf8');
    const productionRoleDeploy = workflow.match(
      /- name: Deploy production-role revision[\s\S]*?- name: Deploy dedicated platform worker/,
    )?.[0] ?? '';
    const dedicatedWorkerDeploy = workflow.match(
      /- name: Deploy dedicated platform worker[\s\S]*?- name: Verify dedicated platform worker/,
    )?.[0] ?? '';

    expect(productionRoleDeploy).toContain('PLATFORM_BACKGROUND_WORKERS_ENABLED=false');
    expect(productionRoleDeploy).toContain('--no-cpu-throttling');
    expect(dedicatedWorkerDeploy).toContain('render-platform-worker-service.mjs');
  });

  it('smokes the pre-VPS auth and onboarding shell surface before promotion', () => {
    const root = process.cwd();
    const workflow = readFileSync(join(root, '.github/workflows/platform-cloud-run.yml'), 'utf8');

    expect(workflow).toContain('Smoke candidate revision');
    expect(workflow).toContain('$CANDIDATE_URL/sign-in');
    expect(workflow).toContain('$CANDIDATE_URL/?billing=setup');
    expect(workflow).toContain('pre-VPS auth shell');
    expect(workflow).toContain('data-matrix-auth-shell="true"');
    expect(workflow).toContain('data-matrix-(billing-gate|boot-sequence)="true"');
    expect(workflow).toContain('did not serve the billing gate or boot sequence');
    expect(workflow).toContain('data-matrix-platform-fallback-auth="true"');
    expect(workflow).toContain('served the platform fallback auth page');
  });

  it('smokes /sign-in through trusted edge-router headers instead of the raw candidate host', () => {
    const root = process.cwd();
    const workflow = readFileSync(join(root, '.github/workflows/platform-cloud-run.yml'), 'utf8');

    expect(workflow).toContain('--secret edge-router-secret');
    expect(workflow).toContain('echo "::add-mask::$edge_router_secret"');
    expect(workflow).toContain('--header "x-forwarded-host: ${app_domain_host}"');
    expect(workflow).toContain('--header "x-matrix-edge-secret: ${edge_router_secret}"');
    expect(workflow).not.toContain('--max-time 10 "$CANDIDATE_URL/sign-in"');
  });

  it('builds browser PostHog clients against the same-origin relay and UI host', () => {
    const root = process.cwd();
    const browserBuildWorkflows = [
      readFileSync(join(root, '.github/workflows/ci.yml'), 'utf8'),
      readFileSync(join(root, '.github/workflows/preview-vps.yml'), 'utf8'),
      readFileSync(join(root, '.github/workflows/host-bundle-release.yml'), 'utf8'),
    ];
    const platformWorkflow = readFileSync(join(root, '.github/workflows/platform-cloud-run.yml'), 'utf8');

    for (const workflow of browserBuildWorkflows) {
      expect(workflow).toMatch(/NEXT_PUBLIC_POSTHOG_API_HOST:[^\n]*['"]?\/relay['"]?/);
      expect(workflow).toMatch(/NEXT_PUBLIC_POSTHOG_HOST:[^\n]*https:\/\/eu\.posthog\.com/);
      expect(workflow).not.toMatch(/NEXT_PUBLIC_POSTHOG_(?:HOST|API_HOST):[^\n]*https:\/\/eu\.i\.posthog\.com/);
    }

    expect(platformWorkflow).toContain("POSTHOG_PUBLIC_HOST: ${{ vars.NEXT_PUBLIC_POSTHOG_HOST || 'https://eu.posthog.com' }}");
    expect(platformWorkflow).toContain("POSTHOG_PUBLIC_API_HOST: ${{ vars.NEXT_PUBLIC_POSTHOG_API_HOST || '/relay' }}");
    expect(platformWorkflow).toContain('_NEXT_PUBLIC_POSTHOG_HOST=$POSTHOG_PUBLIC_HOST');
    expect(platformWorkflow).toContain('_NEXT_PUBLIC_POSTHOG_API_HOST=$POSTHOG_PUBLIC_API_HOST');
  });

  it('redeploys the platform when the Cloud Run workflow itself changes', () => {
    const root = process.cwd();
    const workflow = readFileSync(join(root, '.github/workflows/platform-cloud-run.yml'), 'utf8');

    expect(workflow).toContain('- ".github/workflows/platform-cloud-run.yml"');
  });

  it('redeploys platform-owned integration validation when its gateway source changes', () => {
    const workflow = readFileSync(join(process.cwd(), '.github/workflows/platform-cloud-run.yml'), 'utf8');
    expect(workflow).toContain('- "packages/gateway/src/integrations/**"');
  });

  it('verifies platform Cloud Run promotion sends all traffic to the production-role revision', () => {
    const root = process.cwd();
    const workflow = readFileSync(join(root, '.github/workflows/platform-cloud-run.yml'), 'utf8');

    expect(workflow).toContain('Verify promoted revision traffic');
    expect(workflow).toContain('select(.revisionName == env.PRODUCTION_REVISION) | .percent');
    expect(workflow).toContain('select(.revisionName != env.PRODUCTION_REVISION and (.percent // 0) > 0)');
    expect(workflow).toContain('--image "$IMAGE_DIGEST"');
  });

  it('uses a registry-backed BuildKit cache for platform Cloud Build', () => {
    const root = process.cwd();
    const workflow = readFileSync(join(root, '.github/workflows/platform-cloud-run.yml'), 'utf8');
    const cloudbuild = readFileSync(join(root, 'cloudbuild.platform.yaml'), 'utf8');

    expect(workflow).toContain('CACHE_IMAGE=$cache_image');
    expect(workflow).toContain('matrix-platform:buildcache');
    expect(workflow).toContain('_CACHE_IMAGE=$cache_image');

    expect(cloudbuild).toContain('_CACHE_IMAGE:');
    expect(cloudbuild).toContain('DOCKER_BUILDKIT=1');
    expect(cloudbuild).toContain('BUILDKIT_INLINE_CACHE=1');
    expect(cloudbuild).toContain('--cache-from');
    expect(cloudbuild).toContain('${_CACHE_IMAGE}');
    expect(cloudbuild).toContain('- ${_CACHE_IMAGE}');
  });

  it('writes platform build evidence to the workflow summary before promotion', () => {
    const root = process.cwd();
    const workflow = readFileSync(join(root, '.github/workflows/platform-cloud-run.yml'), 'utf8');

    expect(workflow).toContain('### Platform Cloud Run build');
    expect(workflow).toContain('- source_sha:');
    expect(workflow).toContain('${GITHUB_SHA}');
    expect(workflow).toContain('- lane:');
    expect(workflow).toContain('platform');
    expect(workflow).toContain('- image:');
    expect(workflow).toContain('${image}');
    expect(workflow).toContain('- build_id:');
    expect(workflow).toContain('${build_id}');
    expect(workflow).toContain('- cache_image:');
    expect(workflow).toContain('${cache_image}');
  });

  it('prints actionable Cloud Build diagnostics before failing the platform image job', () => {
    const workflow = readFileSync(join(process.cwd(), '.github/workflows/platform-cloud-run.yml'), 'utf8');
    const buildStep = workflow.slice(
      workflow.indexOf('      - name: Build platform image'),
      workflow.indexOf('      - name: Deploy tagged revision'),
    );

    expect(buildStep).toContain('print_cloud_build_diagnostics()');
    expect(buildStep).toContain('gcloud builds log "$build_id"');
    expect(buildStep).toContain("--format='yaml(status,statusDetail,failureInfo,logUrl)'");

    const terminalFailure = buildStep.indexOf('FAILURE|INTERNAL_ERROR|TIMEOUT|CANCELLED|EXPIRED)');
    const diagnosticsAfterFailure = buildStep.indexOf('print_cloud_build_diagnostics', terminalFailure);
    const failureExit = buildStep.indexOf('exit 1', terminalFailure);
    expect(terminalFailure).toBeGreaterThan(0);
    expect(diagnosticsAfterFailure).toBeGreaterThan(terminalFailure);
    expect(diagnosticsAfterFailure).toBeLessThan(failureExit);

    const pollTimeout = buildStep.indexOf('Timed out waiting for Cloud Build');
    const diagnosticsAfterTimeout = buildStep.indexOf('print_cloud_build_diagnostics', pollTimeout);
    const timeoutExit = buildStep.indexOf('exit 1', pollTimeout);
    expect(pollTimeout).toBeGreaterThan(0);
    expect(diagnosticsAfterTimeout).toBeGreaterThan(pollTimeout);
    expect(diagnosticsAfterTimeout).toBeLessThan(timeoutExit);
  });

  it('publishes main dev host bundles without deploying the fleet', () => {
    const root = process.cwd();
    const workflow = readFileSync(join(root, '.github/workflows/host-bundle-release.yml'), 'utf8');
    const releaseDocs = readFileSync(join(root, 'docs/dev/releases.md'), 'utf8');
    const deployJob = workflow.slice(workflow.indexOf('\n  deploy:'));

    expect(workflow).toContain('deploy_after_publish:');
    expect(workflow).toMatch(/deploy_after_publish:[\s\S]*?default: false/);
    expect(workflow).toContain('Deploy published host bundle');
    expect(deployJob).toContain("github.event_name == 'workflow_dispatch' && inputs.deploy_after_publish");
    expect(deployJob).toContain("(github.ref_type == 'branch' && github.ref_name == 'main') || github.ref_type == 'tag'");
    expect(deployJob).not.toContain("github.event_name == 'push'");
    expect(workflow).not.toContain("|| inputs.severity == 'security'");
    expect(workflow).toContain('PUBLISH_VERSION: ${{ needs.build.outputs.version }}');
    expect(workflow).toContain('VERSION="$PUBLISH_VERSION"');
    expect(workflow).not.toContain('VERSION="${{ needs.build.outputs.version }}"');
    expect(workflow).toContain('DEPLOY_RESPONSE="$(curl --fail --silent --show-error --max-time 60 \\');
    expect(workflow).toContain('failed="$(printf \'%s\' "$DEPLOY_RESPONSE" | jq -r \'.failed // 0\')"');
    expect(workflow).toContain('triggered="$(printf \'%s\' "$DEPLOY_RESPONSE" | jq -r \'.triggered // 0\')"');
    expect(workflow).toContain(".queued // 0");
    expect(workflow).toContain('if [ "$failed" -gt 0 ] || [ "$((triggered + queued))" -eq 0 ]; then');
    expect(workflow).toContain('-d "{\\"version\\":\\"$VERSION\\"}"');
    expect(workflow).not.toContain('Auto-deploy on security severity');
    expect(releaseDocs).toContain('`deploy_after_publish=true`');
    expect(releaseDocs).toContain('Security severity does not override this opt-in deployment gate.');
    expect(releaseDocs).not.toContain('which auto-deploys the built version after publish');
  });

  it('supports a fail-closed targeted retry for one unhealthy customer computer', () => {
    const root = process.cwd();
    const workflow = readFileSync(join(root, '.github/workflows/host-bundle-release.yml'), 'utf8');
    const targetedJob = workflow.slice(workflow.indexOf('\n  targeted-deploy:'));

    expect(workflow).toMatch(/target_unhealthy_customer:[\s\S]*?default: false/);
    expect(workflow).toMatch(/existing_version:[\s\S]*?default: ""/);
    expect(targetedJob).toContain("github.ref_type == 'branch' && github.ref_name == 'main'");
    expect(targetedJob).toContain('inputs.skip_dev_bundle && inputs.target_unhealthy_customer');
    expect(targetedJob).toContain('^v[0-9]{4}\\.[0-9]{2}\\.[0-9]{2}-[0-9]+$');
    expect(targetedJob).toContain(".version == $version");
    expect(targetedJob).toMatch(/^\s+- uses: actions\/checkout@v[47]\s*$/m);
    expect(targetedJob).toContain('node scripts/ci/targeted-fleet-maintenance.mjs select-target');
    expect(targetedJob).toContain('for attempt in $(seq 1 5); do');
    expect(targetedJob).toContain('for attempt in $(seq 1 30); do');
    expect(targetedJob).toContain('{version: $version, handle: $handle}');
    expect(targetedJob).toContain('.triggered == 1 and .failed == 0');
    expect(targetedJob).toContain('.healthy == true and .runtimeVersion == $version');
    expect(targetedJob).toContain('{handle: $handle}');
    expect(targetedJob).toContain('.activated == 1 and .failed == 0 and .complete == true');
    expect(targetedJob).toContain('node scripts/ci/targeted-fleet-maintenance.mjs activate-managed-features');
    expect(targetedJob).toContain('::add-mask::$TARGET_HANDLE');
    expect(targetedJob).not.toContain('printf \'%s\\n\' "$FLEET_RESPONSE"');
  });

  it('publishes mobile OTA updates to preview only by hand and reaches production only by a gated promote', () => {
    const root = process.cwd();
    const source = readFileSync(join(root, '.github/workflows/mobile-ota-update.yml'), 'utf8');
    type Job = {
      if?: string; uses?: string;
      needs?: string | string[];
      environment?: string;
      concurrency?: { 'cancel-in-progress'?: boolean | string };
      steps?: Array<{ run?: string; uses?: string; with?: Record<string, unknown> }>;
    };
    const workflow = parse(source) as {
      on?: {
        push?: unknown;
        pull_request?: { paths?: string[] };
        workflow_dispatch?: { inputs?: { action?: { options?: string[] } } };
      };
      permissions?: Record<string, string>;
      concurrency?: { group?: string; 'cancel-in-progress'?: boolean | string };
      env?: Record<string, string>;
      jobs?: Record<string, Job>;
    };
    const jobs = workflow.jobs ?? {};
    const runs = (job: Job | undefined) => (job?.steps ?? []).map((step) => step.run ?? '').join('\n');

    expect(workflow.permissions).toEqual({ contents: 'read' });

    // Merging to main never publishes anything: preview moves only when someone
    // runs the workflow with `publish-preview`.
    expect(workflow.on?.push).toBeUndefined();
    expect(Object.keys(workflow.on ?? {}).sort()).toEqual(['pull_request', 'workflow_dispatch']);
    expect(workflow.on?.workflow_dispatch?.inputs?.action?.options).toEqual([
      'publish-preview',
      'promote-production',
      'rollback',
    ]);

    // The PR job proves tests and bundling without any credential in reach.
    expect(jobs.test?.environment).toBeUndefined();
    expect(JSON.stringify(jobs.test)).not.toContain('secrets.');

    // An update reaches every build of its app version, so native code must not change within one.
    // The guard runs in the job every publish depends on (mobile-tests.yml, shared with ci.yml), needs
    // full history to find where the version began, and runs for lockfile-only PRs too.
    const sharedTest = (parse(readFileSync(join(root, '.github/workflows/mobile-tests.yml'), 'utf8')) as { jobs: Record<string, Job> }).jobs.test;
    const guardStep = sharedTest?.steps?.findIndex((step) =>
      step.run?.includes('node scripts/ci/mobile-ota-native-guard.mjs'),
    );
    expect(guardStep).toBeGreaterThan(-1);
    const testCheckout = sharedTest?.steps?.find((step) => step.uses?.startsWith('actions/checkout@'));
    expect(testCheckout?.with?.['fetch-depth']).toBe(0);
    expect(workflow.on?.pull_request?.paths).toContain('pnpm-lock.yaml');

    // Only a manual `publish-preview` run from main publishes, and only to
    // preview, bundled with the production EAS environment so the promoted
    // bundle is identical to what was tested.
    const publish = jobs['publish-preview'];
    expect(publish?.needs).toBe('test');
    expect(publish?.environment).toBe('mobile-ota-preview');
    expect(publish?.if).toContain("github.ref == 'refs/heads/main'");
    expect(publish?.if).toContain("github.event_name == 'workflow_dispatch'");
    expect(publish?.if).toContain("inputs.action == 'publish-preview'");
    expect(publish?.if).not.toContain("'push'");
    expect(publish?.concurrency?.['cancel-in-progress']).toBe(false);
    expect(runs(publish)).toContain('--channel preview');
    expect(runs(publish)).toContain('--environment production');
    expect(source).not.toContain('--channel production');

    // Preview only moves forward. Manual runs of one action share a queue and
    // are never cancelled; only a superseded pull request run is. A run whose
    // commit is older than what preview already carries (a re-run of an old
    // job, say) is refused before anything is published.
    expect(workflow.concurrency?.group).toBe(
      "mobile-ota-${{ github.event_name == 'pull_request' && github.ref || inputs.action }}",
    );
    expect(workflow.concurrency?.['cancel-in-progress']).toBe("${{ github.event_name == 'pull_request' }}");
    const publishCheckout = publish?.steps?.find((step) => step.uses?.startsWith('actions/checkout@'));
    expect(publishCheckout?.with?.['fetch-depth']).toBe(0);
    const publishScript = runs(publish);
    const publishCommand = publishScript.indexOf('--channel preview');
    const orderCheck = publishScript.indexOf('git merge-base --is-ancestor "$GITHUB_SHA" "$LAST_COMMIT"');
    expect(orderCheck).toBeGreaterThan(-1);
    expect(orderCheck).toBeLessThan(publishCommand);

    // An update bundled without the Clerk key renders only the "missing
    // configuration" screen, so the key must be readable before publishing.
    const configCheck = publishScript.indexOf('EXPO_PUBLIC_CLERK_PUBLISHABLE_KEY');
    expect(configCheck).toBeGreaterThan(-1);
    expect(configCheck).toBeLessThan(publishCommand);

    // Jobs that hold EXPO_TOKEN must not run action code a tag can repoint.
    const actionRefs = [...Object.values(jobs), sharedTest].flatMap((job) =>
      (job.steps ?? []).flatMap((step) => (step.uses ? [step.uses] : [])),
    );
    expect(actionRefs.length).toBeGreaterThan(0);
    for (const ref of actionRefs) {
      expect(ref).toMatch(/^[\w.-]+\/[\w.-]+@[0-9a-f]{40}$/);
    }

    // Production moves only through the manual, reviewer-gated promote job.
    const production = jobs.production;
    expect(production?.environment).toBe('mobile-ota-production');
    expect(production?.if).toContain("github.event_name == 'workflow_dispatch'");
    expect(production?.if).toContain("github.ref == 'refs/heads/main'");
    expect(production?.if).not.toContain("'push'");
    expect(production?.concurrency?.['cancel-in-progress']).toBe(false);
    expect(runs(production)).toContain('--destination-channel production');
    expect(source.split('--destination-channel production')).toHaveLength(2);

    // The EAS CLI is an exact pin fetched through pnpm, and no expression is
    // interpolated into a shell script.
    expect(workflow.env?.EAS_CLI_VERSION).toMatch(/^\d+\.\d+\.\d+$/);
    expect(source).not.toContain('eas-cli@latest');
    expect(source).not.toMatch(/\bnpx\b|\bnpm (install|i|exec)\b/);
    for (const job of Object.values(jobs)) {
      expect(runs(job)).not.toContain('${{');
    }

    const workflowReadme = readFileSync(join(root, '.github/workflows/README.md'), 'utf8');
    const releaseDocs = readFileSync(join(root, 'docs/dev/releases.md'), 'utf8');
    expect(workflowReadme).toContain('`mobile-ota-update.yml`');
    expect(releaseDocs).toContain('.github/workflows/mobile-ota-update.yml');
  });
});
