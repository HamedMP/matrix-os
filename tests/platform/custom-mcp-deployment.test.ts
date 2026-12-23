import { readFileSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { parse } from 'yaml';
import { describe, expect, it } from 'vitest';
import { INTEGRATION_CUTOVER_REASONS } from '../../packages/platform/src/integration-cutover-readiness.js';

const workflow = parse(readFileSync('.github/workflows/platform-cloud-run.yml', 'utf8'));
const steps = workflow.jobs.deploy.steps as { name: string; run?: string }[];
const step = (name: string) => steps.find((entry) => entry.name === name)!.run!;
const sourceSha = '0123456789abcdef0123456789abcdef01234567';
const baseEnv = Object.fromEntries([
  'GCP_PROJECT_ID', 'GCP_REGION', 'ARTIFACT_REPOSITORY', 'CLOUD_RUN_SERVICE',
  'CLOUD_RUN_SERVICE_ACCOUNT', 'PLATFORM_PUBLIC_URL', 'MATRIX_API_ORIGIN',
  'MATRIX_COLLABORATION_TICKET_ACTIVE_KEY_ID', 'MATRIX_COLLABORATION_ALLOWED_ORIGINS',
  'MATRIX_APP_URL', 'MATRIX_APP_DOMAIN_HOSTS', 'MATRIX_CODE_DOMAIN_HOSTS',
  'PLATFORM_SPEECH_ENABLED', 'MATRIX_PLATFORM_SPEECH_RUNTIME_ENABLED',
  'MATRIX_FUNDED_AI_CONTROL_PLANE_ENABLED', 'MATRIX_FUNDED_AI_RUNTIME_ENABLED',
  'MATRIX_FUNDED_HOST_CONFIG_ENABLED',
  'MATRIX_FUNDED_AI_ADDON_CHECKOUT_ENABLED',
].map((name) => [name, 'fixture']));
baseEnv.PLATFORM_PUBLIC_URL = 'https://app.example.com';
baseEnv.MATRIX_API_ORIGIN = 'https://api.example.com';
baseEnv.PLATFORM_SPEECH_ENABLED = 'false';
baseEnv.MATRIX_PLATFORM_SPEECH_RUNTIME_ENABLED = 'false';
baseEnv.MATRIX_FUNDED_AI_CONTROL_PLANE_ENABLED = 'false';
baseEnv.MATRIX_FUNDED_AI_RUNTIME_ENABLED = 'false';
baseEnv.MATRIX_FUNDED_HOST_CONFIG_ENABLED = 'false';
baseEnv.MATRIX_FUNDED_AI_ADDON_CHECKOUT_ENABLED = 'false';

function validate(overrides: NodeJS.ProcessEnv) {
  return spawnSync('bash', ['-c', step('Validate deployment configuration')], {
    encoding: 'utf8', env: { PATH: process.env.PATH, ...baseEnv,
      DEPLOY_ENVIRONMENT: 'staging', GOLDEN_SNAPSHOT_BUILDS_ENABLED: 'false',
      MATRIX_CARD_TRIALS_ENABLED: 'true', MATRIX_CARD_TRIAL_DAYS: '3', MATRIX_STARTER_TRIAL_DAYS: '14',
      MATRIX_PREBILLING_PROVISIONING_MAX_ACTIVE: '4', CUSTOM_MCP_ENABLED: 'false', MCP_CREDENTIAL_ENCRYPTION_KEY_VERSION: '1', ...overrides },
  });
}

function deploy(enabled: boolean, overrides: Record<string, string> = {}) {
  // Run the actual deployment command with a shell stub; never contact GCP.
  const script = step('Deploy tagged revision').split('candidate_url=')[0];
  return spawnSync('bash', ['-c', `gcloud() { if [ "$2 $3" = "services describe" ]; then return 1; fi; printf '%s\\n' "$@"; }\n${script}\nprintf '%s\\n' "$deploy_json"`], {
    encoding: 'utf8', env: { PATH: process.env.PATH, ...Object.fromEntries(
      Object.keys(workflow.jobs.deploy.env).map((key) => [key, 'fixture'])),
      GITHUB_SHA: sourceSha,
      MATRIX_PUBLIC_SITES_ENABLED: 'false',
      DEPLOY_ENVIRONMENT: 'staging', IMAGE_DIGEST: 'image@sha256:fixture',
      MATRIX_CARD_TRIAL_DAYS: '3', MATRIX_STARTER_TRIAL_DAYS: '14',
      AI_FUNDED_UPSTREAM_PREFERENCE_ENABLED: 'false',
      GOOGLE_TAG_MANAGER_ID: 'GTM-TEST123', GOOGLE_ANALYTICS_MEASUREMENT_ID: '',
      GOOGLE_ANALYTICS_API_SECRET_VERSION: '1',
      WHATSAPP_ENABLED: 'false', WHATSAPP_ENCRYPTION_KEY_VERSION: '1',
      ACCOUNT_DELETION_CONFIGURED: 'false', ACCOUNT_DELETION_ENABLED: 'false',
      SLACK_ENABLED: 'false', METAL_HOSTS_ENABLED: '0', MATRIX_FREE_TIER_ENABLED: '0', MATRIX_FREE_TIER_SLEEP_ENABLED: '0', SLACK_TOKEN_ENCRYPTION_KEY_VERSION: '1',
      WHATSAPP_ADMISSION_MODE: 'allowlist', WHATSAPP_BUSINESS_PHONE_NUMBER: '',
      CUSTOM_MCP_ENABLED: String(enabled), MCP_OAUTH_CLIENT_ID: '', MCP_CREDENTIAL_ENCRYPTION_KEY_VERSION: '1',
      FIGMA_OAUTH_CLIENT_SECRET_VERSION: '1',
      POSTHOG_REST_US_CLIENT_ID: '', POSTHOG_REST_US_CLIENT_SECRET_VERSION: '',
      POSTHOG_REST_EU_CLIENT_ID: '', POSTHOG_REST_EU_CLIENT_SECRET_VERSION: '',
      MCP_OAUTH_CALLBACK_URL: 'https://app.example.com/api/mcp-servers/oauth/callback', ...overrides },
  });
}

describe('Custom MCP Cloud Run deployment', () => {
  it('binds only installed PostHog regions with separate pinned secrets when enabled', () => {
    const us = { POSTHOG_REST_US_CLIENT_ID: 'us-client', POSTHOG_REST_US_CLIENT_SECRET_VERSION: '3' };
    const eu = { POSTHOG_REST_EU_CLIENT_ID: 'eu-client', POSTHOG_REST_EU_CLIENT_SECRET_VERSION: '7' };
    for (const key of Object.keys({ ...us, ...eu })) expect(workflow.jobs.deploy.env[key]).toContain(`vars.${key}`);
    const result = deploy(true, { ...us, ...eu });
    expect(result.status, result.stderr).toBe(0);
    const args = result.stdout.trim().split('\n');
    expect(args[args.indexOf('--set-env-vars') + 1].split('|')).toEqual(expect.arrayContaining([
      'POSTHOG_REST_US_CLIENT_ID=us-client', 'POSTHOG_REST_EU_CLIENT_ID=eu-client']));
    expect(args[args.indexOf('--set-secrets') + 1].split(',')).toEqual(expect.arrayContaining([
      'POSTHOG_REST_US_CLIENT_SECRET=posthog-rest-us-client-secret:3',
      'POSTHOG_REST_EU_CLIENT_SECRET=posthog-rest-eu-client-secret:7']));
    const single = deploy(true, eu);
    expect(single.status, single.stderr).toBe(0);
    expect(single.stdout).not.toContain('POSTHOG_REST_US_');
    expect(single.stdout).toContain('POSTHOG_REST_EU_CLIENT_ID=eu-client');
    const disabled = deploy(false, us);
    expect(disabled.status, disabled.stderr).toBe(0);
    expect(disabled.stdout).not.toContain('POSTHOG_REST_');
  });

  it.each([['id', ''], ['', '2'], ['id', 'latest'], ['id', '0'], ['id|INJECT=true', '3']])(
    'rejects incomplete or unsafe PostHog regional bindings before a build (%s, %s)', (id, version) => {
      const result = validate({ CUSTOM_MCP_ENABLED: 'true', MCP_OAUTH_CALLBACK_URL: 'https://app.example.com/api/mcp-servers/oauth/callback',
        POSTHOG_REST_US_CLIENT_ID: id, POSTHOG_REST_US_CLIENT_SECRET_VERSION: version });
      expect(result.status).toBe(1);
      expect(result.stderr).not.toContain('INJECT');
    });

  it('keeps fixture environment names aligned with workflow inputs', () => {
    expect(Object.keys(baseEnv).filter((name) => !(name in workflow.jobs.deploy.env))).toEqual([]);
  });

  it('passes the broker configuration and dedicated secret to the actual deploy command', () => {
    for (const key of ['CUSTOM_MCP_ENABLED', 'MCP_OAUTH_CLIENT_ID', 'MCP_OAUTH_CALLBACK_URL']) {
      expect(workflow.jobs.deploy.env[key]).toContain(`vars.${key}`);
    }
    const result = deploy(true);
    expect(result.status, result.stderr).toBe(0);
    const args = result.stdout.trim().split('\n');
    const env = args[args.indexOf('--set-env-vars') + 1];
    const secrets = args[args.indexOf('--set-secrets') + 1];
    expect(env.startsWith('^|^')).toBe(true);
    expect(env.slice(3).split('|')).toContain('CUSTOM_MCP_ENABLED=true');
    expect(env.slice(3).split('|')).toContain('AI_FUNDED_UPSTREAM_PREFERENCE_ENABLED=false');
    expect(secrets).not.toContain('AI_FUNDED_UPSTREAM_SELECTION_SECRET=');
    expect(env.slice(3).split('|')).toContain('MATRIX_CARD_TRIAL_DAYS=3');
    expect(env.slice(3).split('|')).toContain('MATRIX_STARTER_TRIAL_DAYS=14');
    expect(env).not.toContain('MCP_CREDENTIAL_ENCRYPTION_KEY=');
    expect(secrets.split(',')).toContain('MCP_CREDENTIAL_ENCRYPTION_KEY=mcp-credential-encryption-key:1');
    expect(result.stdout).toContain('MCP_OAUTH_CALLBACK_URL=https://app.example.com/api/mcp-servers/oauth/callback');
    expect(result.stdout).toContain('MCP_OAUTH_CLIENT_ID=');
    expect(result.stdout).toContain('MCP_CREDENTIAL_ENCRYPTION_KEY=mcp-credential-encryption-key:1');
  });

  it('does not require or bind an encryption secret when explicitly disabled', () => {
    expect(validate({}).status).toBe(0);
    const result = deploy(false);
    expect(result.status, result.stderr).toBe(0);
    expect(result.stdout).toContain('CUSTOM_MCP_ENABLED=false');
    expect(result.stdout).not.toContain('MCP_CREDENTIAL_ENCRYPTION_KEY=');
  });

  it.each([
    { CUSTOM_MCP_ENABLED: 'typo' },
    { CUSTOM_MCP_ENABLED: 'true', MCP_OAUTH_CALLBACK_URL: '' },
    { CUSTOM_MCP_ENABLED: 'true', MCP_OAUTH_CALLBACK_URL: 'http://app.example.com/api/mcp-servers/oauth/callback' },
    { MCP_OAUTH_CLIENT_ID: 'client|INJECTED=true' },
    { CUSTOM_MCP_ENABLED: 'true', MCP_OAUTH_CALLBACK_URL: 'https://wrong.example.com/api/mcp-servers/oauth/callback' },
    { CUSTOM_MCP_ENABLED: 'true', MCP_OAUTH_CALLBACK_URL: 'https://app.example.com/api/mcp-servers/oauth/callback', MCP_CREDENTIAL_ENCRYPTION_KEY_VERSION: 'latest' },
  ])('rejects invalid broker deployment configuration: %j', (env) => {
    expect(validate(env).status).not.toBe(0);
  });

  it.each([
    ['ENABLED', 'serviceAccount:fixture', 0],
    ['DISABLED', 'serviceAccount:fixture', 1],
    ['ENABLED', '', 1],
  ])('checks secret version and runtime access before deployment (%s, %s)', (state, member, status) => {
    const verification = steps.find((entry) => entry.name === 'Verify Custom MCP credential secret');
    expect(verification).toHaveProperty('if', "${{ env.CUSTOM_MCP_ENABLED == 'true' }}");
    const result = spawnSync('bash', ['-c', `
      gcloud() {
        if [ "$2 $3" = "versions describe" ]; then printf '%s\\n' "$TEST_STATE";
        elif [ "$2" = "get-iam-policy" ]; then printf '%s\\n' "$TEST_MEMBER";
        else return 1; fi
      }
      ${verification!.run}
    `], { encoding: 'utf8', env: { PATH: process.env.PATH, ...baseEnv,
      MCP_CREDENTIAL_ENCRYPTION_KEY_VERSION: '1', TEST_STATE: String(state), TEST_MEMBER: String(member) } });
    expect(result.status, result.stderr).toBe(status);
  });

  it('requires a pinned Figma secret version when a client is installed', () => {
    const env = { CUSTOM_MCP_ENABLED: 'true', FIGMA_OAUTH_CLIENT_ID: 'figma_client',
      MCP_OAUTH_CALLBACK_URL: 'https://app.example.com/api/mcp-servers/oauth/callback' };
    expect(validate({ ...env, FIGMA_OAUTH_CLIENT_SECRET_VERSION: '17' }).status).toBe(0);
    for (const version of ['latest', '0', '1,OTHER=unrelated:1']) {
      expect(validate({ ...env, FIGMA_OAUTH_CLIENT_SECRET_VERSION: version }).status).not.toBe(0);
    }
  });

  const cutoverCheck = () => step('Smoke candidate revision').split('"$CANDIDATE_URL/vps/storage-check" >/dev/null')[1]
    ?.split('if [ "$MATRIX_PUBLIC_SITES_ENABLED"')[0];
  const runCutover = (body: string, code = 0) => spawnSync('bash', ['-c', `
    set -euo pipefail
    curl() {
      [[ "$*" == *"--fail-with-body"* && "$*" == *"--max-time 20"* && "$*" == *"Authorization: Bearer fixture"* ]] || return 2
      [[ "$*" == *"https://candidate.example/api/operator/launch-readiness?check=integration-cutover" ]] || return 3
      printf '%s' "$BODY"
      return "$CODE"
    }
    ${cutoverCheck()}
  `], { encoding: 'utf8', env: { PATH: process.env.PATH, CANDIDATE_URL: 'https://candidate.example',
    CANDIDATE_REVISION: 'matrix-123', platform_secret: 'fixture', BODY: body, CODE: String(code) } });
  const cutoverFailed = 'Candidate integration cutover check failed. Traffic remains unchanged.';

  it('refuses an unavailable replacement, wrong revision or failed cutover check before promotion', () => {
    expect(cutoverCheck()).toContain('/api/operator/launch-readiness?check=integration-cutover');
    expect(steps.findIndex(s => s.name === 'Smoke candidate revision'))
      .toBeLessThan(steps.findIndex(s => s.name === 'Deploy production-role revision'));
    const ready = '{"status":"ok","revision":"matrix-123"}';
    const passed = runCutover(ready);
    expect(passed.status).toBe(0);
    expect(passed.stdout + passed.stderr).toBe('');
    for (const [response, code] of [[ready, 22], [ready, 28], ['', 0], ['{}', 0], [ready + ready, 0],
      [ready.replace('123', '122'), 0], [ready.replace('ok', 'missing'), 0]] as const) {
      const failure = runCutover(response, code);
      expect(failure.status).toBe(1);
      expect(failure.stderr).toContain(cutoverFailed);
      expect(failure.stderr + failure.stdout).not.toContain('fixture');
    }
  });

  it('names listed cutover reasons and the Figma setting, and never echoes the reply', () => {
    const failed = (reasons: unknown) => runCutover(JSON.stringify({ error: 'Launch readiness unavailable', reasons }), 22);
    const figma = failed(['figma_client_not_configured']);
    expect(figma.status).toBe(1);
    expect(figma.stderr).toContain(cutoverFailed);
    for (const text of ['figma_client_not_configured', 'FIGMA_OAUTH_CLIENT_ID', 'GitHub production environment', 'figma-oauth-client-secret']) {
      expect(figma.stderr).toContain(text);
    }
    for (const reason of INTEGRATION_CUTOVER_REASONS) {
      const result = failed([reason]);
      expect(result.status).toBe(1);
      expect(result.stderr).toContain(reason);
      expect(result.stderr).not.toMatch(/unrecognised|did not report/);
    }
    expect(failed(['routes_not_mounted', 'posthog_eu_not_configured']).stderr)
      .toMatch(/routes_not_mounted[\s\S]*posthog_eu_not_configured/);
    const secret = 'user_2PrivateOwner';
    for (const [result, note] of [
      [failed([secret, 'figma_client_not_configured']), 'FIGMA_OAUTH_CLIENT_ID'],
      [failed([secret.toLowerCase()]), 'unrecognised'],
      [failed(['user_privateowner', 'routes_not_mounted']), 'routes_not_mounted'],
      [failed(['figma_client_not_configured\nuser_2privateowner']), 'unrecognised'],
      [failed([{ code: secret }]), 'unrecognised'],
      [failed(secret), 'did not report'],
      [failed(Array(20).fill(secret)), 'unrecognised'],
      [runCutover(JSON.stringify({ reasons: ['routes_not_mounted'], padding: secret.repeat(200) }), 22), 'did not report'],
      [runCutover(`<html>${secret}</html>`, 22), 'did not report'],
      [runCutover('', 28), 'did not report'],
    ] as const) {
      expect(result.status).toBe(1);
      expect(result.stderr).toContain(cutoverFailed);
      expect(result.stderr).toContain(note);
      expect(result.stdout).toBe('');
      expect(result.stderr).not.toMatch(/privateowner/i);
    }
    expect(failed([secret, 'figma_client_not_configured']).stderr).toContain('unrecognised');
    expect(failed(['figma_client_not_configured\nuser_2privateowner']).stderr).not.toContain('FIGMA_OAUTH_CLIENT_ID');
    expect(runCutover(JSON.stringify({ reasons: ['routes_not_mounted'], padding: secret.repeat(200) }), 22).stderr)
      .not.toContain('routes_not_mounted');
  });

  it('allows dynamic OAuth registration without a static client ID', () => {
    expect(validate({ CUSTOM_MCP_ENABLED: 'true', MCP_OAUTH_CLIENT_ID: '',
      MCP_OAUTH_CALLBACK_URL: 'https://app.example.com/api/mcp-servers/oauth/callback' }).status).toBe(0);
  });
});
