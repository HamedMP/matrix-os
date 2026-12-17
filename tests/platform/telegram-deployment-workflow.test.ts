import { spawnSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { parse } from 'yaml';
import { describe, expect, it } from 'vitest';

const username = 'ExampleTestBot';
const refs = {
  TELEGRAM_BOT_TOKEN: 'test-bot-token:4',
  TELEGRAM_WEBHOOK_SECRET: 'test-webhook:2',
  TELEGRAM_WEBHOOK_PATH_SECRET: 'test-webhook-path:7',
};
const configured = {
  TELEGRAM_BOT_USERNAME: username,
  ...Object.fromEntries(Object.entries(refs).map(([name, value]) => [`${name}_REF`, value])),
};
const secretEnv = Object.entries(refs).map(([name, ref]) => {
  const [secret, version] = ref.split(':');
  return { name, valueFrom: { secretKeyRef: { name: secret, key: version } } };
});
const apiRevision = {
  metadata: { annotations: {} },
  spec: { serviceAccountName: 'runtime', containers: [{ image: 'image@sha256:test', env: [
    { name: 'ACCOUNT_DELETION_CONFIGURED', value: 'false' },
    { name: 'PLATFORM_BACKGROUND_WORKERS_ENABLED', value: 'false' },
    { name: 'TELEGRAM_BOT_USERNAME', value: username }, ...secretEnv,
  ] }] },
};
function run(mode: string, env: Record<string, string>, revision?: unknown) {
  return spawnSync(process.execPath, ['scripts/ci/platform-telegram-env.mjs', mode], {
    env, input: JSON.stringify(revision), encoding: 'utf8',
  });
}

function renderWorker(revision: typeof apiRevision) {
  const worker = spawnSync(process.execPath, ['scripts/render-platform-worker-service.mjs', 'test-worker', '--role-worker'], {
    input: JSON.stringify(revision), encoding: 'utf8',
  });
  expect(worker.status, worker.stderr).toBe(0);
  return JSON.parse(worker.stdout).spec.template;
}

describe('Telegram Cloud Run deployment', () => {
  it('passes the configured public username and exact Secret Manager versions to the deploy command', () => {
    const env = run('env-bindings', configured);
    expect(env.status, env.stderr).toBe(0);
    expect(env.stdout).toBe(`|TELEGRAM_BOT_USERNAME=${username}`);
    const secrets = run('secret-bindings', configured);
    expect(secrets.stdout).toBe(Object.entries(refs).map(([name, ref]) => `,${name}=${ref}`).join(''));
    for (const mode of ['env-bindings', 'secret-bindings']) {
      const disabled = run(mode, {});
      expect(disabled.status).toBe(0);
      expect(disabled.stdout).toBe('');
      expect(run(mode, { ...configured, TELEGRAM_WEBHOOK_SECRET_REF: 'bad,EXTRA=ref:1' }).status).not.toBe(0);
    }
  });
  it('leaves Telegram unmounted on both roles when the environment is unset', () => {
    const disabledApi = structuredClone(apiRevision);
    const container = disabledApi.spec.containers[0];
    container.env = container.env.filter(entry => !entry.name.startsWith('TELEGRAM_'));
    for (const revision of [disabledApi, renderWorker(disabledApi)]) {
      const result = run('verify-revision', {}, revision);
      expect(result.status, result.stderr).toBe(0);
    }
  });

  it.each(Object.keys(configured))('rejects configuration missing %s before emitting any bindings', key => {
    const partial = { ...configured, [key]: '' };
    for (const mode of ['env-bindings', 'secret-bindings']) {
      const result = run(mode, partial);
      expect(result.status).toBe(1);
      expect(result.stdout).toBe('');
    }
  });

  it('accepts 5 to 32 characters in the bot username, excluding the optional @', () => {
    for (const username of ['AbBot', '@AbBot', 'a'.repeat(29) + 'bot']) {
      const result = run('env-bindings', { ...configured, TELEGRAM_BOT_USERNAME: username });
      expect(result.status, result.stderr).toBe(0);
    }
    for (const username of ['Abot', 'a'.repeat(30) + 'bot']) {
      expect(run('env-bindings', { ...configured, TELEGRAM_BOT_USERNAME: username }).status).not.toBe(0);
    }
  });
  it('verifies the API and rendered singleton worker mount and catches a missing or inline credential', () => {
    const template = renderWorker(apiRevision);
    for (const revision of [apiRevision, template]) {
      expect(run('verify-revision', configured, revision).status).toBe(0);
      expect(run('verify-revision', {}, revision).status).not.toBe(0);
    }
    const incomplete = structuredClone(apiRevision);
    incomplete.spec.containers[0].env.pop();
    expect(run('verify-revision', configured, incomplete).status).not.toBe(0);
    incomplete.spec.containers[0].env.push({ name: 'TELEGRAM_WEBHOOK_PATH_SECRET', value: 'incorrect-inline-value' });
    expect(run('verify-revision', configured, incomplete).status).not.toBe(0);
  });
  it('uses the environment settings in the candidate deploy and checks each release role', () => {
    const deploy = parse(readFileSync('.github/workflows/platform-cloud-run.yml', 'utf8')).jobs.deploy;
    for (const key of Object.keys(configured)) expect(deploy.env[key]).toBe('${{ vars.' + key + ' }}');
    const steps = deploy.steps as { name: string; run?: string }[];
    const tagged = steps.find(step => step.name === 'Deploy tagged revision')!.run!;
    expect(tagged).toMatch(/--set-env-vars .*\$\{telegram_env_bindings\}/);
    expect(tagged).toMatch(/--set-secrets .*\$\{telegram_secret_bindings\}/);
    for (const role of ['Verify deployed provisioning contract', 'Verify production provisioning contract', 'Verify dedicated platform worker']) {
      expect(steps.find(step => step.name === role)?.run).toContain('platform-telegram-env.mjs verify-revision');
    }
  });
});
