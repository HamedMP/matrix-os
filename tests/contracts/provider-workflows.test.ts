import { describe, it, expect } from 'vitest';
import { ProviderWorkflowSchema, ProviderWorkflowStartSchema, ProviderWorkflowKeySchema, ProviderWorkflowConnectionOptionSchema, ProviderWorkflowStartV2Schema, ProviderWorkflowKeyV2Schema, ProviderWorkflowV2Schema, ProviderWorkflowCapabilityV2Schema, ANTIGRAVITY_INSTALLER_URL, officialInstallerCommand } from '@matrix-os/contracts';
const operation = { id: 'workflow_test', harnessInstanceId: 'harness_codex', kind: 'login', state: 'running', expiresAt: '2026-10-01T00:10:00Z', terminalSessionId: null, deviceCode: 'ABCD-EFGH', authorizationUrl: 'https://auth.openai.com/codex/device', safeFailure: null };
describe('additive provider workflow contracts', () => {
  it('keeps commands, URLs and credentials out of generic operation payloads', () => {
    expect(ProviderWorkflowStartSchema.safeParse({ harnessInstanceId: 'harness_codex', kind: 'login', method: 'device_code', idempotencyKey: 'request', command: 'malicious' }).success).toBe(false);
    expect(ProviderWorkflowSchema.safeParse({ ...operation, apiKey: 'sk-synthetic' }).success).toBe(false);
    expect(ProviderWorkflowKeySchema.safeParse({ harnessInstanceId: 'harness_codex', providerId: 'openai', apiKey: 'sk-synthetic\nAuthorization:bad' }).success).toBe(false);
  });
  it('accepts only trusted authorization origins without embedded credentials', () => {
    expect(ProviderWorkflowSchema.safeParse(operation).success).toBe(true);
    for (const authorizationUrl of ['https://auth.openai.com:444/codex/device', 'https://evil.example/codex/device', 'http://auth.openai.com/codex/device', 'https://user:password@auth.openai.com/codex/device']) expect(ProviderWorkflowSchema.safeParse({ ...operation, authorizationUrl }).success).toBe(false);
  });
  it('accepts the Claude sign-in links that supported Claude Code builds print', () => {
    const short = `https://claude.ai/oauth/authorize?z-${'A'.repeat(43)}`;
    for (const authorizationUrl of ['https://claude.com/cai/oauth/authorize?state=fixture', short]) expect(ProviderWorkflowSchema.safeParse({ ...operation, authorizationUrl }).success).toBe(true);
    for (const authorizationUrl of [`${short}A`, `${short}&next=x`, 'https://claude.ai/oauth/authorize?state=fixture', short.replace('claude.ai', 'claude.ai.evil.example')]) expect(ProviderWorkflowSchema.safeParse({ ...operation, authorizationUrl }).success).toBe(false);
  });
});

describe('provider-qualified V2 workflow contracts', () => {
  const option = { id: 'anthropic_key', providerId: 'anthropic', authKind: 'api_key', billingKind: 'api_key', executionKind: 'native', availability: 'available' };
  it('requires exact server-issued option references without accepting provider overrides', () => {
    const start = { harnessInstanceId: 'pi', optionId: 'openai_device', idempotencyKey: 'attempt' };
    expect(ProviderWorkflowStartV2Schema.safeParse(start).success).toBe(true);
    expect(ProviderWorkflowStartV2Schema.safeParse({ ...start, providerId: 'anthropic' }).success).toBe(false);
    expect(ProviderWorkflowStartSchema.safeParse(start).success).toBe(false);
    expect(ProviderWorkflowKeyV2Schema.safeParse({ harnessInstanceId: 'pi', optionId: option.id, apiKey: 'sk-synthetic' }).success).toBe(true);
    expect(ProviderWorkflowKeyV2Schema.safeParse({ harnessInstanceId: 'pi', optionId: option.id, apiKey: 'sk-synthetic\nspoof' }).success).toBe(false);
  });
  it('validates semantic method, billing and availability combinations', () => {
    expect(ProviderWorkflowConnectionOptionSchema.safeParse(option).success).toBe(true);
    for (const invalid of [{ ...option, method: 'browser' }, { ...option, billingKind: 'subscription' }, { ...option, providerId: 'arbitrary' }, { ...option, availability: 'unavailable' }, { ...option, unavailableReason: 'unsupported_runtime' }]) {
      expect(ProviderWorkflowConnectionOptionSchema.safeParse(invalid).success).toBe(false);
    }
    expect(ProviderWorkflowConnectionOptionSchema.safeParse({ ...option, availability: 'unavailable', unavailableReason: 'unsupported_runtime' }).success).toBe(true);
    expect(ProviderWorkflowConnectionOptionSchema.safeParse({ ...option, authKind: 'subscription', billingKind: 'subscription', method: 'device_code' }).success).toBe(true);
  });
  it('adds nonsecret exact connection identity only in V2 receipts', () => {
    const receipt = { ...operation, connectionOption: option };
    expect(ProviderWorkflowV2Schema.safeParse(receipt).success).toBe(true);
    expect(ProviderWorkflowSchema.safeParse(receipt).success).toBe(false);
    expect(ProviderWorkflowV2Schema.safeParse({ ...receipt, connectionOption: { ...option, apiKey: 'secret' } }).success).toBe(false);
    expect(ProviderWorkflowV2Schema.safeParse({ ...operation, connectionOption: null }).success).toBe(true);
  });
});

describe('Antigravity Google sign-in contracts', () => {
  const google = { id: 'google_terminal', providerId: 'google', authKind: 'subscription', method: 'terminal', billingKind: 'subscription', executionKind: 'native', availability: 'available' };
  const row = { harnessInstanceId: 'harness_antigravity', harness: 'antigravity', displayName: 'Antigravity', installState: 'installed', loginMethods: ['terminal'], apiKeyProviders: [], install: false, uninstall: false, logs: true };
  it('accepts Google only as a Terminal sign-in on the Antigravity row', () => {
    expect(ProviderWorkflowConnectionOptionSchema.safeParse(google).success).toBe(true);
    expect(ProviderWorkflowCapabilityV2Schema.safeParse({ ...row, connectionOptions: [google] }).success).toBe(true);
    // Google has no API-key or device flow in Matrix, and other harnesses never sign in with Google.
    expect(ProviderWorkflowConnectionOptionSchema.safeParse({ ...google, authKind: 'api_key', billingKind: 'api_key', method: undefined }).success).toBe(false);
    expect(ProviderWorkflowConnectionOptionSchema.safeParse({ ...google, method: 'device_code' }).success).toBe(false);
    expect(ProviderWorkflowCapabilityV2Schema.safeParse({ ...row, harness: 'codex', harnessInstanceId: 'harness_codex', connectionOptions: [google] }).success).toBe(false);
    expect(ProviderWorkflowCapabilityV2Schema.safeParse({ ...row, connectionOptions: [{ ...google, id: 'openai_terminal', providerId: 'openai' }] }).success).toBe(false);
  });
  it('keeps Google out of API-key submissions', () => {
    expect(ProviderWorkflowKeySchema.safeParse({ harnessInstanceId: 'harness_antigravity', providerId: 'google', apiKey: 'synthetic-key' }).success).toBe(false);
  });
});

describe('Antigravity official installer', () => {
  it('downloads Google installer with bounded curl and always removes the script', () => {
    expect(ANTIGRAVITY_INSTALLER_URL).toBe('https://antigravity.google/cli/install.sh');
    expect(officialInstallerCommand(ANTIGRAVITY_INSTALLER_URL)).toBe('installer="$(mktemp)" && { curl -fsSL --connect-timeout 10 --max-time 120 -o "$installer" https://antigravity.google/cli/install.sh '
      + '&& bash "$installer" --dir "$MATRIX_NODE_PREFIX/bin"; status=$?; rm -f "$installer"; [ "$status" -eq 0 ]; }');
  });
});
