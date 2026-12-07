import { chmod, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { spawnSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { afterEach, describe, expect, it } from 'vitest';
import YAML from 'yaml';

const root = process.cwd();
const waitScript = join(root, 'scripts/wait-preview-provisioning.sh');
const readRuntimeScript = join(root, 'scripts/read-preview-runtime.sh');
const tempDirectories: string[] = [];
const machineId = '30000000-0000-4000-8000-000000000001';

async function runWaitScript(machine: Record<string, unknown>, overrides: NodeJS.ProcessEnv = {}) {
  const directory = await mkdtemp(join(tmpdir(), 'matrix-preview-wait-'));
  tempDirectories.push(directory);
  const curlPath = join(directory, 'curl');
  const jqPath = join(directory, 'jq');
  await writeFile(curlPath, `#!/usr/bin/env node
const fs = require('node:fs');

const statePath = process.env.FAKE_CURL_STATE;
const statusCodes = (process.env.FAKE_HTTP_CODES ?? '200').split(',');
let invocation = 0;
try {
  invocation = Number(fs.readFileSync(statePath, 'utf8'));
} catch (error) {
  if (error?.code !== 'ENOENT') throw error;
}

fs.writeFileSync(statePath, String(invocation + 1));
const statusCode = statusCodes[Math.min(invocation, statusCodes.length - 1)];
const body = statusCode === '200'
  ? process.env.FAKE_FLEET_RESPONSE
  : process.env.FAKE_ERROR_RESPONSE;
process.stdout.write(body + '\\n' + statusCode);
`);
  await writeFile(jqPath, `#!/usr/bin/env node
const fs = require('node:fs');

const args = process.argv.slice(2);
const input = fs.readFileSync(0, 'utf8').trim();

function readArg(name) {
  for (let index = 0; index < args.length - 2; index += 1) {
    if (args[index] === '--arg' && args[index + 1] === name) {
      return args[index + 2];
    }
  }
  return undefined;
}

if (args.includes('-c')) {
  const payload = JSON.parse(input);
  const handle = readArg('h');
  const machineId = readArg('id');
  const machine = payload.machines.find((candidate) =>
    candidate.handle === handle && candidate.machineId === machineId && candidate.deletedAt == null
  ) ?? { status: 'absent', failureCode: null };
  process.stdout.write(JSON.stringify(machine) + '\\n');
} else if (args.includes('-r')) {
  const payload = JSON.parse(input);
  const expression = args[args.length - 1];
  if (expression.includes('.status')) {
    process.stdout.write(String(payload.status) + '\\n');
  } else if (expression.includes('.failureCode')) {
    process.stdout.write(String(payload.failureCode ?? 'unknown') + '\\n');
  } else {
    process.exit(2);
  }
} else {
  process.exit(2);
}
`);
  await chmod(curlPath, 0o755);
  await chmod(jqPath, 0o755);

  return spawnSync('bash', [waitScript], {
    cwd: root,
    encoding: 'utf8',
    env: {
      ...process.env,
      PATH: `${directory}:${process.env.PATH ?? ''}`,
      PLATFORM_PUBLIC_URL: 'https://platform.example',
      PLATFORM_SECRET: 'platform-secret',
      HANDLE: 'pr-1340',
      PREVIEW_MACHINE_ID: machineId,
      PREVIEW_PROVISION_TIMEOUT_SECONDS: '5',
      PREVIEW_PROVISION_POLL_SECONDS: '0',
      FAKE_FLEET_RESPONSE: JSON.stringify({ machines: [machine] }),
      FAKE_ERROR_RESPONSE: 'provider throttling details must stay private',
      FAKE_HTTP_CODES: '200',
      FAKE_CURL_STATE: join(directory, 'curl-state'),
      ...overrides,
    },
  });
}

async function runReadRuntimeScript(failureMode: 'transport' | 'invalid') {
  const directory = await mkdtemp(join(tmpdir(), 'matrix-preview-runtime-'));
  tempDirectories.push(directory);
  const curlPath = join(directory, 'curl');
  await writeFile(curlPath, `#!/usr/bin/env node
const fs = require('node:fs');

const statePath = process.env.FAKE_CURL_STATE;
let invocation = 0;
try { invocation = Number(fs.readFileSync(statePath, 'utf8')); } catch (error) {
  if (error?.code !== 'ENOENT') throw error;
}
fs.writeFileSync(statePath, String(invocation + 1));
if (invocation === 0) {
  process.stdout.write('{"machines":[');
  process.stderr.write('private upstream detail');
  process.exit(process.env.FAKE_FAILURE_MODE === 'transport' ? 56 : 0);
}
process.stdout.write(process.env.FAKE_FLEET_RESPONSE);
`);
  await chmod(curlPath, 0o755);

  return spawnSync('bash', [readRuntimeScript], {
    cwd: root,
    encoding: 'utf8',
    env: {
      ...process.env,
      PATH: `${directory}:${process.env.PATH ?? ''}`,
      PLATFORM_PUBLIC_URL: 'https://platform.example',
      PLATFORM_SECRET: 'platform-secret',
      HANDLE: 'pr-1340',
      PREVIEW_FLEET_MAX_ATTEMPTS: '2',
      PREVIEW_FLEET_RETRY_SECONDS: '0',
      FAKE_CURL_STATE: join(directory, 'curl-state'),
      FAKE_FAILURE_MODE: failureMode,
      FAKE_FLEET_RESPONSE: JSON.stringify({ machines: [{
        handle: 'pr-1340', runtimeSlot: 'pr-1340', status: 'running', healthy: true,
        runtimeVersion: 'v-preview', publicIPv4: '203.0.113.10', deletedAt: null,
        provisionedAt: '2026-11-05T00:00:00Z',
      }] }),
    },
  });
}

const READY_ACCESS = {
  status: 'ready',
  fundedAiConfigured: true,
  speechConfigured: true,
  allocation: {
    ai: { requestsRemaining: 40 },
    speech: { requestsRemaining: 20 },
    maxConcurrency: 1,
    expiresAt: '2026-12-07T00:00:00.000Z',
  },
};

// Runs the real "Activate bounded Preview AI and speech" step against a fake
// platform on a fake clock: `sleep` advances the clock, each platform call costs
// one second, and the platform answers `unavailableCode` until `readyAtSeconds`.
// Real jq parses every answer.
async function runActivationStep(options: { readyAtSeconds: number; unavailableCode?: string }) {
  const directory = await mkdtemp(join(tmpdir(), 'matrix-preview-activate-'));
  tempDirectories.push(directory);
  const workflow = YAML.parse(readFileSync(join(root, '.github/workflows/preview-vps.yml'), 'utf8'));
  const run = workflow.jobs.deploy.steps.find(
    (step: { name?: string }) => step.name === 'Activate bounded Preview AI and speech',
  ).run as string;
  const scriptPath = join(directory, 'activate.sh');
  await writeFile(scriptPath, run);
  await writeFile(join(directory, 'curl'), `#!/usr/bin/env node
const fs = require('node:fs');
const args = process.argv.slice(2);
if (args.some((arg) => arg.endsWith('/vps/fleet'))) {
  process.stdout.write(process.env.FAKE_FLEET_RESPONSE);
  process.exit(0);
}
const read = (path) => { try { return Number(fs.readFileSync(path, 'utf8')); } catch (error) {
  if (error?.code === 'ENOENT') return 0; throw error;
} };
const clock = read(process.env.FAKE_CLOCK);
fs.writeFileSync(process.env.FAKE_CLOCK, String(clock + 1));
fs.writeFileSync(process.env.FAKE_CURL_STATE, String(read(process.env.FAKE_CURL_STATE) + 1));
const code = clock >= Number(process.env.FAKE_READY_AT) ? '200' : process.env.FAKE_UNAVAILABLE_CODE;
fs.writeFileSync(args[args.indexOf('-o') + 1], code === '200'
  ? process.env.FAKE_READY_RESPONSE
  : JSON.stringify({ error: 'Preview access activation failed' }));
process.stdout.write(code);
`);
  await writeFile(join(directory, 'sleep'), `#!/usr/bin/env node
const fs = require('node:fs');
let clock = 0;
try { clock = Number(fs.readFileSync(process.env.FAKE_CLOCK, 'utf8')); } catch (error) {
  if (error?.code !== 'ENOENT') throw error;
}
fs.writeFileSync(process.env.FAKE_CLOCK, String(clock + Number(process.argv[2])));
`);
  await chmod(join(directory, 'curl'), 0o755);
  await chmod(join(directory, 'sleep'), 0o755);

  const statePath = join(directory, 'curl-state');
  const clockPath = join(directory, 'clock');
  const result = spawnSync('bash', ['-e', scriptPath], {
    cwd: directory,
    encoding: 'utf8',
    env: {
      ...process.env,
      PATH: `${directory}:${process.env.PATH ?? ''}`,
      RUNNER_TEMP: directory,
      PLATFORM_PUBLIC_URL: 'https://platform.example',
      PLATFORM_SECRET: 'platform-secret',
      HANDLE: 'pr-1340',
      FAKE_CURL_STATE: statePath,
      FAKE_CLOCK: clockPath,
      FAKE_READY_AT: String(options.readyAtSeconds),
      FAKE_UNAVAILABLE_CODE: options.unavailableCode ?? '503',
      FAKE_READY_RESPONSE: JSON.stringify(READY_ACCESS),
      FAKE_FLEET_RESPONSE: JSON.stringify({ machines: [{
        handle: 'pr-1340', runtimeSlot: 'pr-1340', provisioningClass: 'preview', status: 'running',
        activationState: 'authorized', deletedAt: null, healthy: true, clerkUserId: 'user_preview',
        machineId, runtimeTokenEpoch: 3,
      }] }),
    },
  });
  const readNumber = (path: string) => {
    try { return Number(readFileSync(path, 'utf8')); } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') return 0;
      throw error;
    }
  };
  return { ...result, attempts: readNumber(statePath), elapsedSeconds: readNumber(clockPath) };
}

afterEach(async () => {
  await Promise.all(tempDirectories.splice(0).map((directory) => rm(directory, { recursive: true, force: true })));
});

describe('Preview VPS provisioning workflow', () => {
  it('builds native preview modules on the customer-compatible release runner', () => {
    const preview = YAML.parse(readFileSync(join(root, '.github/workflows/preview-vps.yml'), 'utf8'));
    const release = YAML.parse(readFileSync(join(root, '.github/workflows/host-bundle-release.yml'), 'utf8'));

    expect(preview.jobs.build['runs-on']).toBe('ubuntu-24.04');
    expect(preview.jobs.build['runs-on']).toBe(release.jobs.build['runs-on']);
  });

  it('publishes no privileged runtime credential in the exact-head handoff artifact', () => {
    const workflow = YAML.parse(readFileSync(join(root, '.github/workflows/preview-vps.yml'), 'utf8'));
    const deployStep = workflow.jobs.deploy.steps.find(
      (step: { name?: string }) => step.name === 'Deploy preview bundle to preview VPS',
    ).run as string;
    const artifact = workflow.jobs.deploy.steps.find(
      (step: { name?: string }) => step.name === 'Publish exact-head preview runtime route',
    );

    expect(deployStep).toContain("'{handle:$handle,address:$address}' > preview-runtime-route.json");
    expect(deployStep).not.toContain('plaintext=/tmp/preview-runtime-access.json');
    expect(deployStep).not.toContain('--arg token "$runtime_token"');
    expect(artifact.with.path.trim()).toBe('preview-runtime-route.json');
  });

  it('activates only the exact server-authoritative Preview generation after deployment', () => {
    const workflow = YAML.parse(readFileSync(join(root, '.github/workflows/preview-vps.yml'), 'utf8'));
    const step = workflow.jobs.deploy.steps.find(
      (candidate: { name?: string }) => candidate.name === 'Activate bounded Preview AI and speech',
    );
    const run = step.run as string;
    expect(run).toContain('.provisioningClass == "preview"');
    expect(run).toContain('.activationState == "authorized"');
    expect(run).toContain('expectedRuntimeTokenEpoch:$epoch');
    expect(run).toContain('/vps/preview/access/activate');
    // The platform answers permanent refusals (ENG-465) with 409; fail fast with an actionable message.
    expect(run).toContain('[ "$code" = "409" ]');
    expect(run).toContain('not retrying');
    expect(run).toContain('.allocation.ai.requestsRemaining > 0');
    expect(run).toContain('.allocation.speech.requestsRemaining > 0');
    expect(run).not.toContain('MATRIX_PREVIEW_RUNTIME_SECRET');
  });

  // ENG-715: the funded AI leg and then the speech leg each restart the preview
  // gateway (observed 22-51 s), and the platform answers a retryable 503 until
  // the gateway is back. Activation must wait out both restarts.
  const TWO_GATEWAY_RESTARTS_SECONDS = 120;

  it('waits out the funded AI and speech gateway restarts before giving up', async () => {
    const result = await runActivationStep({ readyAtSeconds: TWO_GATEWAY_RESTARTS_SECONDS });

    expect(result.status, result.stderr).toBe(0);
    expect(result.elapsedSeconds).toBeGreaterThanOrEqual(TWO_GATEWAY_RESTARTS_SECONDS);
    expect(JSON.parse(result.stdout)).toMatchObject({ status: 'ready', aiRequestsRemaining: 40 });
  });

  it('gives up within a bounded wait when the platform stays unavailable', async () => {
    const result = await runActivationStep({ readyAtSeconds: Number.MAX_SAFE_INTEGER });

    expect(result.status).toBe(1);
    expect(result.elapsedSeconds).toBeGreaterThanOrEqual(TWO_GATEWAY_RESTARTS_SECONDS);
    expect(result.elapsedSeconds).toBeLessThanOrEqual(5 * 60);
    expect(result.stderr).toContain('Bounded Preview AI and speech activation failed with HTTP 503.');
  });

  it.each([['409', 'not retrying'], ['400', 'failed with HTTP 400']])(
    'does not retry a non-retryable %s activation answer',
    async (code, message) => {
      const result = await runActivationStep({ readyAtSeconds: 1, unavailableCode: code });

      expect(result.status).toBe(1);
      expect(result.attempts).toBe(1);
      expect(result.stderr).toContain(message);
    },
  );

  it('keeps funded activation behind the same-repository trusted deploy gate', () => {
    const workflow = YAML.parse(readFileSync(join(root, '.github/workflows/preview-vps.yml'), 'utf8'));
    const gate = workflow.jobs.gate.steps.find(
      (candidate: { name?: string }) => candidate.name === 'Decide action',
    ).run as string;
    expect(gate).toContain('if [ "$head_repo" != "$GITHUB_REPOSITORY" ]');
    expect(gate).toContain('Fork PRs never get preview VPSes');
    expect(workflow.jobs.deploy.if).toContain("needs.gate.outputs.action == 'deploy'");
    expect(workflow.jobs.deploy.needs).toEqual(['execution_origin', 'gate', 'build']);
  });

  it('collects bounded updater diagnostics before an install timeout', () => {
    const workflow = readFileSync(join(root, '.github/workflows/preview-vps.yml'), 'utf8');
    const deployStep = YAML.parse(workflow).jobs.deploy.steps.find(
      (step: { name?: string }) => step.name === 'Deploy preview bundle to preview VPS',
    ).run as string;

    expect(deployStep).toContain('collect_preview_diagnostics()');
    expect(deployStep).toContain('"/opt/matrix/app/.update-error.json"');
    expect(deployStep).toContain('metadata.st_size > limit');
    expect(deployStep).toContain('state["updateError"]');
    expect(deployStep).toContain('state["updateVersion"]');
    expect(deployStep).not.toContain('/usr/bin/journalctl');
    expect(deployStep).toContain('collect_preview_diagnostics || true');
    expect(deployStep.indexOf('collect_preview_diagnostics || true'))
      .toBeLessThan(deployStep.indexOf('Timed out waiting for ${HANDLE}'));
  });

  it.each(['transport', 'invalid'] as const)(
    'retries a transient %s fleet response without exposing upstream details',
    async (failureMode) => {
      const result = await runReadRuntimeScript(failureMode);

      expect(result.status, result.stderr).toBe(0);
      expect(JSON.parse(result.stdout)).toMatchObject({
        handle: 'pr-1340', runtimeVersion: 'v-preview', healthy: true,
      });
      expect(result.stderr).toContain('Preview fleet status unavailable; retrying.');
      expect(result.stderr).not.toContain('private upstream detail');
    },
  );

  it('uses the bounded fleet reader for install polling', () => {
    const workflow = YAML.parse(readFileSync(join(root, '.github/workflows/preview-vps.yml'), 'utf8'));
    const trustedReaderCheckout = workflow.jobs.deploy.steps.find(
      (step: { name?: string }) => step.name === 'Checkout trusted preview runtime reader',
    );
    const deployStep = workflow.jobs.deploy.steps.find(
      (step: { name?: string }) => step.name === 'Deploy preview bundle to preview VPS',
    ).run as string;

    expect(trustedReaderCheckout).toMatchObject({
      uses: 'actions/checkout@v6',
      with: {
        ref: '${{ needs.execution_origin.outputs.trusted_ref }}',
        path: '.trusted-preview-workflow',
        'sparse-checkout': 'scripts/read-preview-runtime.sh',
        'sparse-checkout-cone-mode': false,
        'persist-credentials': false,
      },
    });
    expect(deployStep).toContain(
      'runtime="$(.trusted-preview-workflow/scripts/read-preview-runtime.sh)"',
    );
    expect(deployStep).not.toContain('runtime="$(./scripts/read-preview-runtime.sh)"');
  });

  it('budgets the job for provisioning, bounded repair, and workflow overhead', () => {
    const workflow = YAML.parse(readFileSync(join(root, '.github/workflows/preview-vps.yml'), 'utf8'));
    const deploy = workflow.jobs.deploy;
    const checkoutSteps = deploy.steps.filter((step: { uses?: string }) => step.uses === 'actions/checkout@v6');
    const provisionSeconds = Number(deploy.env.PREVIEW_PROVISION_TIMEOUT_SECONDS);
    const installSeconds = Number(deploy.env.PREVIEW_INSTALL_TIMEOUT_SECONDS);
    const workflowOverheadSeconds = 15 * 60;

    expect(deploy['timeout-minutes'] * 60)
      .toBeGreaterThanOrEqual(provisionSeconds + (2 * installSeconds) + workflowOverheadSeconds);
    expect(checkoutSteps).toEqual([
      expect.objectContaining({
        if: "needs.gate.outputs.action == 'deploy'",
        with: { ref: '${{ needs.gate.outputs.head_sha }}' },
      }),
      expect.objectContaining({
        if: "needs.gate.outputs.action == 'deploy_existing'",
        with: { ref: '${{ needs.execution_origin.outputs.trusted_ref }}' },
      }),
      expect.objectContaining({
        with: expect.objectContaining({
          ref: '${{ needs.execution_origin.outputs.trusted_ref }}',
          path: '.trusted-preview-workflow',
        }),
      }),
    ]);
    expect(workflow.jobs.gate.steps.find((step: { name?: string }) => step.name === 'Decide action').run)
      .toContain('[ "${EXECUTION_ORIGIN_VERIFIED:-false}" != "true" ]');
    expect(deploy.steps.find((step: { name?: string }) => step.name === 'Provision or resume preview VPS').run)
      .toContain('PREVIEW_MACHINE_ID="$accepted_machine_id" ./scripts/wait-preview-provisioning.sh');
  });

  it('returns successfully when the accepted machine is running', async () => {
    const result = await runWaitScript({
      handle: 'pr-1340',
      machineId,
      status: 'running',
      failureCode: null,
      deletedAt: null,
    });

    expect(result.status).toBe(0);
  });

  it('backs off and recovers from a transient fleet rate limit', async () => {
    const result = await runWaitScript({
      handle: 'pr-1340',
      machineId,
      status: 'running',
      failureCode: null,
      deletedAt: null,
    }, { FAKE_HTTP_CODES: '429,200' });

    expect(result.status).toBe(0);
    expect(result.stderr).toContain('Preview fleet status is throttled; retrying');
    expect(result.stderr).not.toContain('provider throttling details');
  });

  it('reports a coarse terminal failure code', async () => {
    const result = await runWaitScript({
      handle: 'pr-1340',
      machineId,
      status: 'failed',
      failureCode: 'registration_timeout',
      deletedAt: null,
    });

    expect(result.status).toBe(1);
    expect(result.stderr).toContain('code: registration_timeout');
  });

  it('replaces malformed failure codes and bounds the wait', async () => {
    const malformed = await runWaitScript({
      handle: 'pr-1340',
      machineId,
      status: 'failed',
      failureCode: 'provider secret: do not print',
      deletedAt: null,
    });
    const timedOut = await runWaitScript({
      handle: 'pr-1340',
      machineId,
      status: 'provisioning',
      failureCode: null,
      deletedAt: null,
    }, { PREVIEW_PROVISION_TIMEOUT_SECONDS: '0' });

    expect(malformed.status).toBe(1);
    expect(malformed.stderr).toContain('code: unknown');
    expect(malformed.stderr).not.toContain('provider secret');
    expect(timedOut.status).toBe(1);
    expect(timedOut.stderr).toContain('Timed out waiting for pr-1340');
  });
});
