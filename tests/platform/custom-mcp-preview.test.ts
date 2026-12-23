import { readFileSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { parse } from 'yaml';
import { describe, expect, it } from 'vitest';

const workflow = parse(readFileSync('.github/workflows/preview-platform.yml', 'utf8'));
const deploy = workflow.jobs.preview.steps.find((s: { name?: string }) => s.name === 'Deploy zero-traffic tagged revision to preview service').run as string;

function previewDeployment(enabled: boolean, clients: Record<string, string> = {}, repeat = false) {
  const script = deploy.split('service_base_url=')[0];
  const retry = repeat ? 'deploy_preview https://second---preview.example.com' : '';
  return spawnSync('bash', ['-c', `
    gcloud() {
      if [ "$1 $2 $3" = "secrets versions describe" ]; then
        echo '{"state":"ENABLED","name":"projects/fixture/secrets/platform-preview-secret/versions/6"}'
      elif [ "$1 $2" = "run deploy" ]; then
        printf '%s\\n' "$@"
      else
        return 1
      fi
    }
    ${script}
    service_base_url=https://preview-service.run.app
    deploy_preview https://pr-42---preview.example.com
    ${retry}`], {
    encoding: 'utf8', env: { PATH: process.env.PATH, GCP_PROJECT_ID: 'fixture', GCP_REGION: 'region',
      CLOUD_RUN_PREVIEW_SERVICE: 'preview', CLOUD_RUN_SERVICE_ACCOUNT: 'preview-sa', IMAGE: 'image',
      PR_NUMBER: '42', PREVIEW_PUBLIC_URL: 'https://preview.example.com', MATRIX_CARD_TRIALS_ENABLED: 'true',
      MATRIX_CARD_TRIAL_DAYS: '3', MATRIX_STARTER_TRIAL_DAYS: '14', CUSTOM_MCP_ENABLED: String(enabled),
      MATRIX_FUNDED_AI_CONTROL_PLANE_ENABLED: 'false', MATRIX_FUNDED_AI_RUNTIME_ENABLED: 'false',
      MATRIX_COLLABORATION_TICKET_ACTIVE_KEY_ID: 'collaboration-preview-v1', ...clients },
  });
}

describe('Custom MCP isolated platform preview', () => {
  const clients = {
    POSTHOG_PREVIEW_REST_US_CLIENT_ID: 'preview-us', POSTHOG_PREVIEW_REST_US_CLIENT_SECRET_VERSION: '4',
    POSTHOG_REST_EU_CLIENT_ID: 'production-eu', POSTHOG_REST_EU_CLIENT_SECRET_VERSION: '8',
  };

  it('isolates preview credentials even when a production region is configured', () => {
    const result = previewDeployment(true, clients);
    expect(result.status, result.stderr).toBe(0);
    expect(result.stdout).toContain('POSTHOG_REST_US_CLIENT_ID=preview-us');
    expect(result.stdout).toContain('POSTHOG_REST_US_CLIENT_SECRET=posthog-rest-us-client-secret-preview:4');
    expect(result.stdout).not.toContain('POSTHOG_REST_EU_');
    expect(previewDeployment(false, clients).stdout).not.toContain('POSTHOG_REST_');
    expect(previewDeployment(true, { ...clients, POSTHOG_PREVIEW_REST_US_CLIENT_SECRET_VERSION: 'latest' }).status).toBe(1);
  });

  it.each([true, false])('clears stale regional bindings on a shared preview update when enabled=%s', (enabled) => {
    const job = workflow.jobs['connect-share-preview'];
    const script = job.steps.find((s: { name?: string }) => s.name === 'Enable the existing tagged host without moving traffic').run;
    const update = script.slice(script.indexOf('custom_mcp_args=()'), script.indexOf('if ! [[ "$PREVIEW_CLERK_USER_ID"'));
    const result = spawnSync('bash', ['-c', `set -euo pipefail\ngcloud() { printf '%s\\n' "$@"; }\n${update}`], {
      encoding: 'utf8', env: { PATH: process.env.PATH, CUSTOM_MCP_ENABLED: String(enabled), ...clients,
        CLOUD_RUN_PREVIEW_SERVICE: 'preview', GCP_PROJECT_ID: 'fixture', GCP_REGION: 'region', image: 'fixture',
        PR_NUMBER: '42', public_origin: 'https://preview.example.com', url: 'https://pr-42.run.app', service_base_url: 'https://preview.run.app' },
    });
    expect(result.status, result.stderr).toBe(0);
    const args = result.stdout.trim().split('\n');
    expect(args[args.indexOf('--remove-env-vars') + 1].split(',')).toContain('POSTHOG_REST_EU_CLIENT_ID');
    expect(args[args.indexOf('--remove-secrets') + 1].split(',')).toContain('POSTHOG_REST_EU_CLIENT_SECRET');
    expect(result.stdout.includes('POSTHOG_REST_US_CLIENT_SECRET=posthog-rest-us-client-secret-preview:4')).toBe(enabled);
    expect(result.stdout.includes('POSTHOG_REST_US_CLIENT_ID=preview-us')).toBe(enabled);
    expect(result.stdout).not.toContain('production-eu');
    for (const key of ['POSTHOG_PREVIEW_REST_US_CLIENT_ID', 'POSTHOG_PREVIEW_REST_US_CLIENT_SECRET_VERSION']) {
      for (const input of [job.env, workflow.jobs.preview.env]) expect(input[key]).toContain(`vars.${key}`);
    }
  });

  it.each([true, false])('binds only the preview key when enabled=%s', (enabled) => {
    expect(workflow.on.workflow_dispatch.inputs.custom_mcp.default).toBe(false);
    const result = previewDeployment(enabled);
    expect(result.status, result.stderr).toBe(0);
    const args = result.stdout.trim().split('\n');
    const env = args[args.indexOf('--set-env-vars') + 1];
    const secrets = args[args.indexOf('--set-secrets') + 1];
    expect(env.slice(3).split('|')).toContain(`CUSTOM_MCP_ENABLED=${enabled}`);
    expect(env.slice(3).split('|')).toContain('MATRIX_CARD_TRIAL_DAYS=3');
    expect(env.slice(3).split('|')).toContain('MATRIX_STARTER_TRIAL_DAYS=14');
    expect(env.slice(3).split('|')).toContain('MCP_OAUTH_CALLBACK_URL=https://pr-42---preview.example.com/api/mcp-servers/oauth/callback');
    expect(env.startsWith('^|^')).toBe(true);
    expect(env.slice(3).split('|')).toContain('MATRIX_APP_DOMAIN_HOSTS=preview.example.com,pr-42---preview.example.com,preview-service.run.app');
    expect(env.slice(3).split('|')).toContain('MATRIX_APP_ORIGIN=https://preview.example.com');
    expect(env).not.toContain('MCP_CREDENTIAL_ENCRYPTION_KEY=');
    expect(secrets).not.toContain('MCP_CREDENTIAL_ENCRYPTION_KEY=mcp-credential-encryption-key:');
    expect(secrets.includes('MCP_CREDENTIAL_ENCRYPTION_KEY=mcp-credential-encryption-key-preview:1')).toBe(enabled);
    expect(result.stdout).not.toContain('FIGMA_OAUTH_CLIENT_ID=');
    expect(result.stdout).not.toContain('FIGMA_OAUTH_CLIENT_SECRET=');
  });

  it('binds the Figma preview app when its client ID is configured', () => {
    const result = previewDeployment(true, { FIGMA_PREVIEW_OAUTH_CLIENT_ID: 'preview-figma' });
    expect(result.status, result.stderr).toBe(0);
    expect(result.stdout).toContain('FIGMA_OAUTH_CLIENT_ID=preview-figma');
    expect(result.stdout).toContain('FIGMA_OAUTH_CLIENT_SECRET=figma-oauth-client-secret-preview:1');
  });

  it('keeps per-origin preview settings and both OAuth clients isolated on retries', () => {
    const result = previewDeployment(true, { ...clients, FIGMA_PREVIEW_OAUTH_CLIENT_ID: 'preview-figma',
      SLACK_PREVIEW_ENABLED: 'true', SLACK_PREVIEW_BROWSER_ORIGIN: 'https://slack.example.com',
      SLACK_PREVIEW_ENV_BINDINGS: '|SLACK_APP_ID=fixture' }, true);
    expect(result.status, result.stderr).toBe(0);
    const args = result.stdout.trim().split('\n');
    const groups = args.flatMap((arg, i) => arg === '--set-env-vars' ? [args[i + 1]!.slice(3).split('|')] : []);
    expect(groups).toHaveLength(2);
    for (const [i, host] of ['pr-42', 'second'].entries()) {
      const origin = `https://${host}---preview.example.com`;
      const vars = groups[i]!;
      for (const entry of ['POSTHOG_REST_US_CLIENT_ID=preview-us', 'FIGMA_OAUTH_CLIENT_ID=preview-figma',
        'SLACK_APP_ID=fixture', `MATRIX_COLLABORATION_RELAY_ORIGIN=${origin}`, `MCP_OAUTH_CALLBACK_URL=${origin}/api/mcp-servers/oauth/callback`]) {
        expect(vars.filter(item => item === entry)).toHaveLength(1);
      }
    }
  });

  it('rejects an invalid explicit Figma secret version', () => {
    const result = previewDeployment(true, {
      FIGMA_PREVIEW_OAUTH_CLIENT_ID: 'preview-figma', FIGMA_PREVIEW_OAUTH_CLIENT_SECRET_VERSION: 'latest',
    });
    expect(result.status).toBe(1);
    expect(result.stderr).toContain('Invalid preview Figma OAuth client binding');
    expect(result.stdout).not.toContain('FIGMA_OAUTH_CLIENT_SECRET=');
  });
});
