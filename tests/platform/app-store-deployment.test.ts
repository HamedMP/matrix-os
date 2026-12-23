import { generateKeyPairSync } from 'node:crypto';
import { chmodSync, existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { spawnSync } from 'node:child_process';
import { parse } from 'yaml';
import { afterEach, describe, expect, it } from 'vitest';
import { loadAppStoreConfig } from '../../packages/platform/src/app-store/config.js';

// App Store purchases on the platform deploy (spec 2796): off unless APP_STORE_PURCHASES_ENABLED is
// exactly 'true'. The key, key ID, issuer ID and sandbox allowlist come from Secret Manager at
// pinned versions; only the switch and the version numbers are GitHub variables.
const root = process.cwd();
const script = join(root, 'scripts/ci/platform-app-store-env.sh');
const workflowText = readFileSync(join(root, '.github/workflows/platform-cloud-run.yml'), 'utf8');
const workflow = parse(workflowText);
const steps = workflow.jobs.deploy.steps as { name: string; run?: string; if?: string }[];
const stepIndex = (name: string) => steps.findIndex((entry) => entry.name === name);
const step = (name: string) => steps.find((entry) => entry.name === name)!;

const dirs: string[] = [];
afterEach(() => { for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true }); });
function tempDir(prefix: string): string {
  const dir = mkdtempSync(join(tmpdir(), prefix)); dirs.push(dir); return dir;
}

const versions = {
  APP_STORE_SERVER_API_KEY_VERSION: '3',
  APP_STORE_SERVER_KEY_ID_VERSION: '4',
  APP_STORE_ISSUER_ID_VERSION: '5',
  APP_STORE_SANDBOX_ALLOWLIST_VERSION: '6',
};
const enabled = { APP_STORE_PURCHASES_ENABLED: 'true', ...versions };
const secretBindings = [
  'APP_STORE_SERVER_API_KEY=app-store-server-api-key:3',
  'APP_STORE_SERVER_KEY_ID=app-store-server-key-id:4',
  'APP_STORE_ISSUER_ID=app-store-issuer-id:5',
  'APP_STORE_SANDBOX_ALLOWLIST=app-store-sandbox-allowlist:6',
];
const offValues = [undefined, '', 'false', 'TRUE', 'True', '1', 'yes', 'true '];

const ecKey = generateKeyPairSync('ec', { namedCurve: 'prime256v1' })
  .privateKey.export({ type: 'pkcs8', format: 'pem' }).toString();
const rsaKey = generateKeyPairSync('rsa', { modulusLength: 2048 })
  .privateKey.export({ type: 'pkcs8', format: 'pem' }).toString();
// Every value is distinctive, so a test can prove none of them is ever printed.
const goodValues = {
  APP_STORE_SERVER_API_KEY: ecKey,
  APP_STORE_SERVER_KEY_ID: 'QX7K2M9PLD',
  APP_STORE_ISSUER_ID: '6f3a9c1e-2b4d-4e8f-9a7b-1c2d3e4f5a6b',
  APP_STORE_SANDBOX_ALLOWLIST: 'user_reviewDemo4471,user_reviewFresh8823',
};
type SecretValues = Record<keyof typeof goodValues, string>;
const secretName = {
  APP_STORE_SERVER_API_KEY: 'app-store-server-api-key',
  APP_STORE_SERVER_KEY_ID: 'app-store-server-key-id',
  APP_STORE_ISSUER_ID: 'app-store-issuer-id',
  APP_STORE_SANDBOX_ALLOWLIST: 'app-store-sandbox-allowlist',
} as const;
const accessor = 'roles/secretmanager.secretAccessor';
const runtimeMember = 'serviceAccount:runtime@example.com';
function policy(member: string, condition?: object) {
  return JSON.stringify({ bindings: [{ role: accessor, members: [member], ...(condition ? { condition } : {}) }] });
}

// A stand-in gcloud: records every call and answers from MOCK_* variables. It never contacts GCP.
function stubGcloud(): { dir: string; log: string } {
  const dir = tempDir('matrix-app-store-deploy-');
  const log = join(dir, 'gcloud.log');
  writeFileSync(join(dir, 'gcloud'), `#!/usr/bin/env bash
printf '%s\\n' "$*" >> "$GCLOUD_LOG"
secret=""; previous=""
for arg in "$@"; do if [ "$previous" = "--secret" ]; then secret="$arg"; fi; previous="$arg"; done
case "$*" in
  *"run revisions describe"*) printf '%s' "$MOCK_REVISION" ;;
  *"projects get-iam-policy"*) printf '%s' "$MOCK_PROJECT_POLICY" ;;
  *"secrets get-iam-policy"*) printf '%s' "$MOCK_SECRET_POLICY" ;;
  *"secrets versions access"*)
    name="MOCK_VALUE_\${secret//-/_}"
    if [ -z "\${!name+set}" ]; then exit 1; fi
    printf '%s' "\${!name}" ;;
  *"secrets versions describe"*)
    name="MOCK_STATE_\${secret//-/_}"
    if [ "\${!name:-ENABLED}" = "MISSING" ]; then echo "NOT_FOUND" >&2; exit 1; fi
    printf '%s\\n' "\${!name:-ENABLED}" ;;
  *) exit 1 ;;
esac
`);
  chmodSync(join(dir, 'gcloud'), 0o700);
  return { dir, log };
}

function run(mode: string, settings: NodeJS.ProcessEnv = {}, options: {
  values?: Partial<SecretValues>; env?: unknown[]; extra?: NodeJS.ProcessEnv;
} = {}) {
  const { dir, log } = stubGcloud();
  const values = { ...goodValues, ...options.values };
  const base = Object.fromEntries(Object.entries(process.env).filter(([name]) => !name.startsWith('APP_STORE_')));
  const mocks = Object.fromEntries(Object.entries(values).map(([name, value]) =>
    [`MOCK_VALUE_${secretName[name as keyof SecretValues].replaceAll('-', '_')}`, value]));
  const result = spawnSync('bash', [script, mode, 'reviewed-revision'], {
    encoding: 'utf8',
    env: {
      ...base, PATH: `${dir}:${process.env.PATH}`, GCLOUD_LOG: log,
      GCP_PROJECT_ID: 'example', GCP_REGION: 'example', CLOUD_RUN_SERVICE_ACCOUNT: 'runtime@example.com',
      MOCK_SECRET_POLICY: policy(runtimeMember), MOCK_PROJECT_POLICY: JSON.stringify({ bindings: [] }),
      MOCK_REVISION: JSON.stringify({ spec: { containers: [{ env: options.env ?? [] }] } }),
      ...mocks, ...settings, ...options.extra,
    },
  });
  const calls = existsSync(log) ? readFileSync(log, 'utf8') : '';
  return { ...result, calls, output: result.stdout + result.stderr };
}

function expectNoValuePrinted(output: string, values: Partial<SecretValues> = {}) {
  const all = { ...goodValues, ...values };
  for (const value of Object.values(all)) {
    for (const fragment of value.split(/[\n,]/).map((part) => part.trim()).filter((part) => part.length >= 8)) {
      if (fragment.startsWith('-----')) continue;
      expect(output).not.toContain(fragment);
    }
  }
}

const revisionEnv = [
  { name: 'APP_STORE_PURCHASES_ENABLED', value: 'true' },
  ...secretBindings.map((binding) => {
    const [name, reference] = binding.split('=');
    const [secret, key] = reference.split(':');
    return { name, valueFrom: { secretKeyRef: { name: secret, key } } };
  }),
];

describe('App Store deployment settings script', () => {
  it.each(offValues)('stays off for APP_STORE_PURCHASES_ENABLED=%j: no bindings, no checks, no gcloud call', (value) => {
    const settings = value === undefined ? { ...versions } : { ...versions, APP_STORE_PURCHASES_ENABLED: value };
    for (const mode of ['validate', 'env-bindings', 'secret-bindings', 'preflight-secrets', 'verify-revision']) {
      const result = run(mode, settings);
      expect(result.status, result.stderr).toBe(0);
      expect(result.stdout).toBe('');
      expect(result.calls).toBe('');
    }
    // Versions are not checked while off: a broken or missing one cannot fail today's deploy.
    expect(run('validate', { APP_STORE_PURCHASES_ENABLED: value, APP_STORE_SERVER_KEY_ID_VERSION: 'latest' }).status).toBe(0);
    expect(run('validate', value === undefined ? {} : { APP_STORE_PURCHASES_ENABLED: value }).status).toBe(0);
  });

  it('renders the switch and four pinned secret bindings when on, and never the Xcode setting', () => {
    const env = run('env-bindings', enabled);
    expect(env.status, env.stderr).toBe(0);
    expect(env.stdout).toBe('|APP_STORE_PURCHASES_ENABLED=true');
    const secrets = run('secret-bindings', enabled);
    expect(secrets.status, secrets.stderr).toBe(0);
    expect(secrets.stdout).toBe(`,${secretBindings.join(',')}`);
    const xcode = run('env-bindings', { ...enabled, APP_STORE_ALLOW_XCODE_ENVIRONMENT: '1' });
    expect(xcode.stdout + run('secret-bindings', { ...enabled, APP_STORE_ALLOW_XCODE_ENVIRONMENT: '1' }).stdout)
      .not.toContain('XCODE');
    expect(env.calls + secrets.calls).toBe('');
  });

  it.each(Object.keys(versions))('fails before any GCP call and names the secret when %s is missing or malformed', (name) => {
    const secret = secretName[name.replace(/_VERSION$/, '') as keyof SecretValues];
    for (const version of ['', 'latest', '0', '01', '-1', '1.5', '3|INJECTED=1', '3,OTHER=other:1', ' 3', '12345678901']) {
      for (const mode of ['validate', 'env-bindings', 'secret-bindings', 'preflight-secrets']) {
        const result = run(mode, { ...enabled, [name]: version });
        expect(result.status, `${mode} ${version}`).toBe(1);
        expect(result.stdout).toBe('');
        expect(result.stderr).toContain(secret);
        expect(result.stderr).toContain(name);
        expect(result.stderr).not.toContain('INJECTED');
        expect(result.calls).toBe('');
      }
    }
  });

  it('preflights every secret, its enabled version and runtime access without printing a value', () => {
    const good = run('preflight-secrets', enabled);
    expect(good.status, good.stderr).toBe(0);
    expectNoValuePrinted(good.output);
    for (const secret of Object.values(secretName)) {
      expect(good.calls).toContain(`secrets versions describe ${versions[`${Object.entries(secretName)
        .find(([, value]) => value === secret)![0]}_VERSION` as keyof typeof versions]} --secret ${secret}`);
    }
    for (const [name, secret] of Object.entries(secretName)) {
      const mock = `MOCK_STATE_${secret.replaceAll('-', '_')}`;
      for (const state of ['DISABLED', 'DESTROYED', 'MISSING']) {
        const result = run('preflight-secrets', enabled, { extra: { [mock]: state } });
        expect(result.status, `${name} ${state}`).toBe(1);
        expect(result.stderr).toContain(secret);
        expectNoValuePrinted(result.output);
      }
    }
  });

  it.each([
    ['APP_STORE_SERVER_API_KEY', rsaKey],
    ['APP_STORE_SERVER_API_KEY', 'not-a-private-key-0451'],
    ['APP_STORE_SERVER_KEY_ID', 'QX7K2M9PLD\n'],
    ['APP_STORE_SERVER_KEY_ID', 'qx7k2m9pld'],
    ['APP_STORE_ISSUER_ID', '6f3a9c1e-2b4d-4e8f-9a7b-1c2d3e4f5a6b\n'],
    ['APP_STORE_ISSUER_ID', 'issuer-0451-not-a-uuid'],
    ['APP_STORE_SANDBOX_ALLOWLIST', 'user_reviewDemo4471,reviewer-0451@example.com'],
  ] as const)('names only the secret whose value %s is invalid, never the value', (name, value) => {
    const result = run('preflight-secrets', enabled, { values: { [name]: value } });
    expect(result.status).toBe(1);
    expect(result.stderr).toContain(secretName[name]);
    for (const [other, secret] of Object.entries(secretName)) {
      if (other !== name) expect(result.stderr).not.toContain(secret);
    }
    expectNoValuePrinted(result.output, { [name]: value });
    expect(result.output).not.toContain('0451');
  });

  it('accepts a direct or unconditional project grant and rejects conditional, missing or unreadable access', () => {
    const none = JSON.stringify({ bindings: [] });
    const condition = { title: 'expires', expression: "request.time < timestamp('2030-01-01T00:00:00Z')" };
    const preflight = (secretPolicy: string, projectPolicy: string) =>
      run('preflight-secrets', enabled, { extra: { MOCK_SECRET_POLICY: secretPolicy, MOCK_PROJECT_POLICY: projectPolicy } });
    expect(preflight(policy(runtimeMember), none).status).toBe(0);
    expect(preflight(none, policy(runtimeMember)).status).toBe(0);
    expect(preflight(none, policy(runtimeMember, condition)).status).toBe(1);
    expect(preflight(policy(runtimeMember, condition), none).status).toBe(1);
    expect(preflight(none, none).status).toBe(1);
    expect(preflight(policy('serviceAccount:other@example.com'), none).status).toBe(1);
    expect(preflight('not-json', none).status).toBe(1);
  });

  it('accepts exactly the secret values the platform accepts at startup', () => {
    // The preflight runs before the build, without the platform's code, so it repeats the
    // startup rules. Each case runs through both: they must agree, or a deploy that passes
    // the preflight could still fail at startup.
    const many = Array.from({ length: 51 }, (_, index) => `user_reviewer${index}`).join(',');
    const cases: Partial<SecretValues>[] = [
      {},
      { APP_STORE_SERVER_API_KEY: `${ecKey}\n` },
      { APP_STORE_SERVER_API_KEY: ecKey.trim().replaceAll('\n', '\\n') },
      { APP_STORE_SERVER_API_KEY: rsaKey },
      { APP_STORE_SERVER_API_KEY: '' },
      { APP_STORE_SERVER_API_KEY: `${ecKey}${' '.repeat(4100)}` },
      { APP_STORE_SERVER_KEY_ID: 'QX7K2M9PLD\n' },
      { APP_STORE_SERVER_KEY_ID: 'QX7K2M9PL' },
      { APP_STORE_ISSUER_ID: '6F3A9C1E-2B4D-4E8F-9A7B-1C2D3E4F5A6B' },
      { APP_STORE_ISSUER_ID: ' 6f3a9c1e-2b4d-4e8f-9a7b-1c2d3e4f5a6b' },
      { APP_STORE_SANDBOX_ALLOWLIST: 'user_reviewDemo4471, user_reviewFresh8823\n' },
      { APP_STORE_SANDBOX_ALLOWLIST: '' },
      { APP_STORE_SANDBOX_ALLOWLIST: ' , ' },
      { APP_STORE_SANDBOX_ALLOWLIST: many },
      { APP_STORE_SANDBOX_ALLOWLIST: 'user_reviewDemo4471,user_' },
      { APP_STORE_SANDBOX_ALLOWLIST: `user_${'a'.repeat(65)}` },
    ];
    for (const values of cases) {
      const startup = (() => {
        try {
          return loadAppStoreConfig({ APP_STORE_PURCHASES_ENABLED: 'true', ...goodValues, ...values }) !== null;
        } catch (error: unknown) {
          if (error instanceof Error) return false;
          throw error;
        }
      })();
      const preflight = run('preflight-secrets', enabled, { values });
      expect(preflight.status === 0, `${JSON.stringify(Object.keys(values))} ${preflight.stderr}`).toBe(startup);
    }
  }, 120_000);

  it('verifies the deployed revision carries exactly the pinned bindings and no Xcode setting', () => {
    expect(run('verify-revision', enabled, { env: revisionEnv }).status).toBe(0);
    const without = (name: string) => revisionEnv.filter((entry) => entry.name !== name);
    for (const entry of revisionEnv) expect(run('verify-revision', enabled, { env: without(entry.name) }).status).toBe(1);
    expect(run('verify-revision', enabled, { env: [...without('APP_STORE_SERVER_KEY_ID'),
      { name: 'APP_STORE_SERVER_KEY_ID', value: goodValues.APP_STORE_SERVER_KEY_ID }] }).status).toBe(1);
    expect(run('verify-revision', { ...enabled, APP_STORE_ISSUER_ID_VERSION: '9' }, { env: revisionEnv }).status).toBe(1);
    expect(run('verify-revision', enabled, { env: [...without('APP_STORE_PURCHASES_ENABLED'),
      { name: 'APP_STORE_PURCHASES_ENABLED', value: 'false' }] }).status).toBe(1);
    expect(run('verify-revision', enabled, { env: [...revisionEnv, revisionEnv[1]] }).status).toBe(1);
    for (const value of ['1', '0']) {
      const xcode = run('verify-revision', enabled, { env: [...revisionEnv, { name: 'APP_STORE_ALLOW_XCODE_ENVIRONMENT', value }] });
      expect(xcode.status).toBe(1);
    }
    const failure = run('verify-revision', enabled, { env: [...without('APP_STORE_SERVER_KEY_ID'),
      { name: 'APP_STORE_SERVER_KEY_ID', value: goodValues.APP_STORE_SERVER_KEY_ID }] });
    expectNoValuePrinted(failure.output);
  });
});

// The deploy command itself, with gcloud replaced by a function that prints its arguments.
const deployEnv: NodeJS.ProcessEnv = {
  ...Object.fromEntries(Object.keys(workflow.jobs.deploy.env).map((key) => [key, 'fixture'])),
  GITHUB_SHA: '0123456789abcdef0123456789abcdef01234567',
  MATRIX_PUBLIC_SITES_ENABLED: 'false', DEPLOY_ENVIRONMENT: 'staging', IMAGE_DIGEST: 'image@sha256:fixture',
  MATRIX_CARD_TRIAL_DAYS: '3', MATRIX_STARTER_TRIAL_DAYS: '14', AI_FUNDED_UPSTREAM_PREFERENCE_ENABLED: 'false',
  GOOGLE_TAG_MANAGER_ID: 'GTM-TEST123', GOOGLE_ANALYTICS_MEASUREMENT_ID: '', GOOGLE_ANALYTICS_API_SECRET_VERSION: '1',
  WHATSAPP_ENABLED: 'false', WHATSAPP_ENCRYPTION_KEY_VERSION: '1', ACCOUNT_DELETION_CONFIGURED: 'false',
  ACCOUNT_DELETION_ENABLED: 'false', SLACK_ENABLED: 'false', SLACK_TOKEN_ENCRYPTION_KEY_VERSION: '1',
  METAL_HOSTS_ENABLED: '0', MATRIX_FREE_TIER_ENABLED: '0', MATRIX_FREE_TIER_SLEEP_ENABLED: '0',
  WHATSAPP_ADMISSION_MODE: 'allowlist', WHATSAPP_BUSINESS_PHONE_NUMBER: '', CUSTOM_MCP_ENABLED: 'false',
  MCP_OAUTH_CLIENT_ID: '', MCP_CREDENTIAL_ENCRYPTION_KEY_VERSION: '1', FIGMA_OAUTH_CLIENT_SECRET_VERSION: '1',
  POSTHOG_REST_US_CLIENT_ID: '', POSTHOG_REST_US_CLIENT_SECRET_VERSION: '',
  POSTHOG_REST_EU_CLIENT_ID: '', POSTHOG_REST_EU_CLIENT_SECRET_VERSION: '',
  MCP_OAUTH_CALLBACK_URL: 'https://app.example.com/api/mcp-servers/oauth/callback',
};
const deployBody = step('Deploy tagged revision').run!.split('candidate_url=')[0];
// Today's deploy step: the same command without this change's two variables.
const todayBody = deployBody
  .replace(/^ *app_store_(env|secret)_bindings=.*\n/gm, '')
  .replaceAll('${app_store_env_bindings}', '')
  .replaceAll('${app_store_secret_bindings}', '');
function deploy(settings: NodeJS.ProcessEnv, body = deployBody) {
  const base = Object.fromEntries(Object.entries(deployEnv).filter(([name]) => !name.startsWith('APP_STORE_')));
  const result = spawnSync('bash', ['-c', `gcloud() { if [ "$2 $3" = "services describe" ]; then return 1; fi; printf '%s\\n' "$@"; }\n${body}\nprintf '%s\\n' "$deploy_json"`], {
    encoding: 'utf8', env: { PATH: process.env.PATH, ...base, ...settings },
  });
  expect(result.status, result.stderr).toBe(0);
  const args = result.stdout.trim().split('\n');
  const env = args[args.indexOf('--set-env-vars') + 1];
  expect(env.startsWith('^|^')).toBe(true);
  return {
    args,
    env: env.slice(3).split('|'),
    secrets: args[args.indexOf('--set-secrets') + 1].split(','),
  };
}

describe('App Store settings in the platform deploy workflow', () => {
  it('reads only the switch and the version numbers from GitHub variables, never a secret value', () => {
    const jobEnv = workflow.jobs.deploy.env as Record<string, string>;
    expect(jobEnv.APP_STORE_PURCHASES_ENABLED).toBe("${{ vars.APP_STORE_PURCHASES_ENABLED || 'false' }}");
    for (const name of Object.keys(versions)) expect(jobEnv[name]).toBe(`\${{ vars.${name} }}`);
    expect(Object.keys(jobEnv).filter((name) => name.startsWith('APP_STORE_')).sort())
      .toEqual(['APP_STORE_PURCHASES_ENABLED', ...Object.keys(versions)].sort());
    expect(workflowText).not.toContain('APP_STORE_ALLOW_XCODE_ENVIRONMENT');
    expect(workflowText).not.toMatch(/secrets\.APP_STORE_/);
    expect(workflow.on.push.paths).toContain('scripts/ci/platform-app-store-env.sh');
  });

  it.each(offValues)('deploys today\'s exact bindings when the switch is %j', (value) => {
    expect(deployBody).toContain('${app_store_env_bindings}');
    expect(deployBody).toContain('${app_store_secret_bindings}');
    expect(todayBody).not.toContain('app_store');
    const today = deploy({}, todayBody);
    const off = deploy({ ...versions, ...(value === undefined ? {} : { APP_STORE_PURCHASES_ENABLED: value }) });
    expect(off.args).toEqual(today.args);
    expect(off.args.join('\n')).not.toContain('APP_STORE_');
  });

  it('adds only the switch and the four pinned secrets to the tagged candidate when on', () => {
    const off = deploy({ APP_STORE_PURCHASES_ENABLED: 'false' });
    const on = deploy(enabled);
    expect(on.env.filter((entry) => entry.startsWith('APP_STORE_'))).toEqual(['APP_STORE_PURCHASES_ENABLED=true']);
    expect(on.secrets.filter((entry) => entry.startsWith('APP_STORE_'))).toEqual(secretBindings);
    expect(on.env.filter((entry) => !entry.startsWith('APP_STORE_'))).toEqual(off.env);
    expect(on.secrets.filter((entry) => !entry.startsWith('APP_STORE_'))).toEqual(off.secrets);
    const others = (args: string[]) => args.filter((arg) => !arg.startsWith('^|^') && !arg.startsWith('PLATFORM_DATABASE_URL='));
    expect(others(on.args)).toEqual(others(off.args));
    expect(on.args.join('\n')).not.toContain('XCODE');
  });

  it('checks the settings and secrets before the image is built, and only when on', () => {
    const validate = step('Validate deployment configuration').run!;
    expect(validate).toContain('scripts/ci/platform-app-store-env.sh validate');
    const preflight = step('Verify opted-in App Store secrets');
    expect(preflight.if).toBe("${{ env.APP_STORE_PURCHASES_ENABLED == 'true' }}");
    expect(preflight.run).toBe('scripts/ci/platform-app-store-env.sh preflight-secrets');
    expect(stepIndex('Validate deployment configuration')).toBeLessThan(stepIndex('Build platform image'));
    expect(stepIndex('Verify opted-in App Store secrets')).toBeLessThan(stepIndex('Build platform image'));
    expect(stepIndex('Verify opted-in App Store secrets')).toBeGreaterThan(stepIndex('Set up gcloud'));
  });

  it('verifies the candidate, the production-role revision and the dedicated worker', () => {
    const candidate = step('Verify deployed App Store contract');
    expect(candidate.if).toBe("${{ env.APP_STORE_PURCHASES_ENABLED == 'true' }}");
    expect(candidate.run).toBe('scripts/ci/platform-app-store-env.sh verify-revision "$CANDIDATE_REVISION"');
    expect(stepIndex('Verify deployed App Store contract')).toBeLessThan(stepIndex('Smoke candidate revision'));
    const production = step('Verify production App Store contract');
    expect(production.if).toBe("${{ (github.event_name == 'push' || inputs.promote) && env.APP_STORE_PURCHASES_ENABLED == 'true' }}");
    expect(production.run).toBe('scripts/ci/platform-app-store-env.sh verify-revision "$PRODUCTION_REVISION"');
    expect(stepIndex('Verify production App Store contract')).toBeGreaterThan(stepIndex('Deploy production-role revision'));
    expect(stepIndex('Verify production App Store contract')).toBeLessThan(stepIndex('Promote revision'));
    expect(step('Verify dedicated platform worker').run)
      .toContain('scripts/ci/platform-app-store-env.sh verify-revision "$worker_revision"');
    // The production-role revision merges onto the candidate's template: it must never set or drop these.
    const fastPath = step('Deploy production-role revision').run!;
    expect(fastPath).not.toMatch(/APP_STORE_|--set-env-vars|--set-secrets|--clear-env-vars|--clear-secrets|--remove-secrets/);
  });

  it('carries the candidate\'s App Store bindings into the rendered worker service', () => {
    const candidate = {
      metadata: { annotations: { 'run.googleapis.com/client-name': 'gcloud' } },
      spec: {
        serviceAccountName: 'runtime@example.com',
        containers: [{
          image: 'image@sha256:fixture',
          env: [
            { name: 'PLATFORM_BACKGROUND_WORKERS_ENABLED', value: 'false' },
            { name: 'ACCOUNT_DELETION_CONFIGURED', value: 'false' },
            ...revisionEnv,
          ],
        }],
      },
    };
    const rendered = spawnSync('node', ['scripts/render-platform-worker-service.mjs', 'matrix-platform-worker'], {
      encoding: 'utf8', input: JSON.stringify(candidate),
    });
    expect(rendered.status, rendered.stderr).toBe(0);
    const workerSpec = JSON.parse(rendered.stdout).spec.template.spec;
    const result = run('verify-revision', enabled, { env: workerSpec.containers[0].env });
    expect(result.status, result.stderr).toBe(0);
  });
});
