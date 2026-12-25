import { spawnSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { parse } from 'yaml';
import {
  loadDiscordConnectConfig, loadGitHubConnectConfig, loadGoogleWorkspaceConfig, loadLinearConfig, loadSlackConnectConfig,
} from '../../packages/platform/src/google-workspace-startup.js';

const script = 'scripts/ci/platform-connect-apps-env.mjs';
const app = 'https://app.matrix-os.test';
const google = ['DRIVE', 'CALENDAR', 'DOCS', 'SHEETS', 'CONTACTS', 'SLIDES'];
const dev = { LINEAR: 'abc-123', SLACK_CONNECT: '12.34', GITHUB_CONNECT: 'qa-client', DISCORD_CONNECT: '12345' };
const input: Record<string, string> = {
  MATRIX_APP_URL: app + '/', GOOGLE_WORKSPACE_CREDENTIAL_ENCRYPTION_KEY_VERSION: '6', DISCORD_CONNECT_BOT_TOKEN_VERSION: '4',
};
for (const [i, name] of google.entries()) {
  input['GOOGLE_' + name + '_OAUTH_CLIENT_ID'] = (100 + i) + '-test.apps.googleusercontent.com';
  input['GOOGLE_' + name + '_OAUTH_CLIENT_SECRET_VERSION'] = '3';
}
for (const [name, id] of Object.entries(dev)) {
  input[name + '_OAUTH_CLIENT_ID'] = id;
  input[name + '_OAUTH_CLIENT_SECRET_VERSION'] = '7';
  input[name + '_CREDENTIAL_ENCRYPTION_KEY_VERSION'] = '9';
}
// Repository variables cannot start with the reserved GITHUB_ prefix.
const variable = (name: string) => name.startsWith('GITHUB_') ? 'MATRIX_' + name : name;
function run(mode: string, values: Record<string, string>) {
  const env = Object.fromEntries(Object.entries(values).map(([key, value]) => [variable(key), value]));
  return spawnSync(process.execPath, [script, mode], { env, encoding: 'utf8' });
}
function values(raw: string, separator: string) {
  return Object.fromEntries(raw.split(separator).slice(1).map(binding => binding.split('=')));
}

describe('Connect Apps installation in Platform Cloud Run', () => {
  it('keeps every registration optional and leaves the old deployment unchanged by default', () => {
    for (const mode of ['validate', 'env-bindings', 'secret-bindings']) {
      const result = run(mode, {});
      expect(result.status, result.stderr).toBe(0);
      expect(result.stdout).toBe('');
    }
  });

  it('installs just Contacts with its shared key, callback and pinned secret', () => {
    const env = Object.fromEntries(Object.entries(input).filter(([key]) => /^(MATRIX_APP|GOOGLE_CONTACTS|GOOGLE_WORKSPACE)/.test(key)));
    expect(values(run('env-bindings', env).stdout, '|')).toEqual({
      GOOGLE_CONTACTS_OAUTH_CLIENT_ID: input.GOOGLE_CONTACTS_OAUTH_CLIENT_ID,
      GOOGLE_WORKSPACE_OAUTH_CALLBACK_URL: app + '/api/integrations/google-workspace/oauth/callback',
    });
    expect(values(run('secret-bindings', env).stdout, ',')).toEqual({
      GOOGLE_CONTACTS_OAUTH_CLIENT_SECRET: 'google-contacts-oauth-client-secret:3',
      GOOGLE_WORKSPACE_CREDENTIAL_ENCRYPTION_KEY: 'google-workspace-credential-encryption-key:6',
    });
  });

  it('delivers all ten clients to the production config loaders without exposing a secret as a plain env value', () => {
    const plain = values(run('env-bindings', input).stdout, '|');
    const secrets = values(run('secret-bindings', input).stdout, ',');
    expect(Object.keys(plain)).toHaveLength(15);
    expect(Object.keys(secrets)).toHaveLength(16);
    const env: NodeJS.ProcessEnv = { NEXT_PUBLIC_MATRIX_APP_URL: app, ...plain };
    for (const [i, [key, ref]] of Object.entries(secrets).entries()) {
      expect(plain).not.toHaveProperty(key);
      expect(ref).toBe(key.toLowerCase().replaceAll('_', '-') + ':' + input[key + '_VERSION']);
      env[key] = String(i + 10).repeat(32);
    }
    const workspace = loadGoogleWorkspaceConfig(env);
    expect(workspace).toBeDefined();
    for (const name of google) {
      expect(Object.values(workspace!)).toContain(input['GOOGLE_' + name + '_OAUTH_CLIENT_ID']);
    }
    for (const [service, loader] of Object.entries({ linear: loadLinearConfig, slack: loadSlackConnectConfig,
      github: loadGitHubConnectConfig, discord: loadDiscordConnectConfig })) {
      expect(loader(env)?.redirectUri).toBe(app + '/api/integrations/' + service + '/oauth/callback');
    }
  });

  it.each([
    { GOOGLE_WORKSPACE_CREDENTIAL_ENCRYPTION_KEY_VERSION: '' }, { GOOGLE_DRIVE_OAUTH_CLIENT_SECRET_VERSION: 'latest' },
    { DISCORD_CONNECT_BOT_TOKEN_VERSION: '0' }, { GITHUB_CONNECT_OAUTH_CLIENT_ID: 'x|SECRET=x' },
    { LINEAR_OAUTH_CLIENT_SECRET_VERSION: '5,INJECTED=foo' }, { SLACK_CONNECT_OAUTH_CLIENT_ID: 'not-slack' },
    { GOOGLE_DOCS_OAUTH_CLIENT_ID: '100-other.apps.googleusercontent.com' },
    { GMAIL_OAUTH_CLIENT_ID: '105-gmail.apps.googleusercontent.com' }, { GOOGLE_SLIDES_OAUTH_CLIENT_ID: '' },
    { MATRIX_APP_URL: 'http://app.matrix-os.test' }, { MATRIX_APP_URL: 'https://app.matrix-os.test/path' },
    { MATRIX_APP_URL: 'https://app.matrix-os.test?test=1' }, { MATRIX_APP_URL: 'https://test@fake.test' },
  ])('fails before emitting a partial binding when configuration is unsafe or incomplete, case %#', invalid => {
    for (const mode of ['validate', 'env-bindings', 'secret-bindings']) {
      const result = run(mode, { ...input, ...invalid });
      expect(result.status).toBe(1);
      expect(result.stdout).toBe('');
      expect(result.stderr).toMatch(/Connect Apps/);
    }
  });

  it('uses these values for the real service definition and verifies metadata before the build', () => {
    const workflow = parse(readFileSync('.github/workflows/platform-cloud-run.yml', 'utf8'));
    const job = Object.values<{env: Record<string, string>; steps: {run?: string; env?: Record<string, string>}[]}>(workflow.jobs)
      .find(candidate => candidate.env?.GMAIL_OAUTH_CLIENT_ID);
    expect(job?.env.MATRIX_APP_URL).toContain('vars.MATRIX_APP_URL');
    const installationSteps = job!.steps.filter(step => step.run?.includes(script));
    expect(installationSteps).toHaveLength(3);
    for (const key of Object.keys(input).filter(name => name !== 'MATRIX_APP_URL')) {
      const name = variable(key);
      expect(job?.env[name]).toBeUndefined();
      for (const step of installationSteps) expect(step.env?.[name]).toContain('vars.' + name);
    }
    const steps = job!.steps.map(step => step.run || '');
    const verify = steps.findIndex(run => run.includes(script + ' secret-bindings') && run.includes('get-iam-policy'));
    expect(verify).toBeGreaterThan(-1);
    expect(verify).toBeLessThan(steps.findIndex(run => run.includes('gcloud builds submit')));
    const deploy = steps.find(run => run.includes('gcloud run deploy') && run.includes('--set-env-vars'));
    for (const [mode, option] of [['env', '--set-env-vars'], ['secret', '--set-secrets']]) {
      expect(deploy).toContain('connect_apps_' + mode + '_bindings="$(node ' + script + ' ' + mode + '-bindings)"');
      expect(deploy?.split('\n').find(line => line.includes(option))).toContain('$' + '{connect_apps_' + mode + '_bindings}');
    }
  });
  it('checks only configured secret metadata and rejects disabled versions or missing access', () => {
    const script = parse(readFileSync('.github/workflows/platform-cloud-run.yml', 'utf8'));
    const step = Object.values<{steps: {run?: string; env?: Record<string, string>}[]}>(script.jobs).flatMap(job => job.steps ?? [])
      .find(step => step.run?.includes('platform-connect-apps-env.mjs secret-bindings') && step.run.includes('get-iam-policy'));
    expect(step).toBeDefined();
    // Capture the exact workflow command. Never use a real cloud account.
    const fake = `
      gcloud() {
        case "$1 $2 $3" in
          "secrets versions describe") echo "$4 $6" >&2; echo "$STUB_STATE" ;;
          "secrets get-iam-policy google-contacts-"*|"secrets get-iam-policy google-workspace-"*) echo "$STUB_POLICY" ;;
          *) return 70 ;;
        esac
      }
    `;
    const policy = JSON.stringify({ bindings: [{ role: 'roles/secretmanager.secretAccessor', members: ['serviceAccount:qa'] }] });
    const check = (values: Record<string, string>) => spawnSync('bash', ['-c', fake + step!.run], {
      encoding: 'utf8',
      env: { PATH: process.env.PATH, GCP_PROJECT_ID: 'qa', CLOUD_RUN_SERVICE_ACCOUNT: 'qa',
        STUB_STATE: 'ENABLED', STUB_POLICY: policy, ...values },
    });
    const none = check({});
    expect(none.status, none.stderr).toBe(0);
    expect(none.stderr).toBe('');
    const contacts = Object.fromEntries(Object.entries(input).filter(([key]) => /^(MATRIX_APP|GOOGLE_CONTACTS|GOOGLE_WORKSPACE)/.test(key)));
    const enabled = check(contacts);
    expect(enabled.status, enabled.stderr).toBe(0);
    expect(enabled.stderr).toContain('3 google-contacts-oauth-client-secret');
    expect(enabled.stderr).toContain('6 google-workspace-credential-encryption-key');
    expect(check({ ...contacts, STUB_STATE: 'DISABLED' }).status).not.toBe(0);
    expect(check({ ...contacts, STUB_POLICY: '{}' }).status).not.toBe(0);
  });

});
