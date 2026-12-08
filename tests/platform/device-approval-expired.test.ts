import { describe, expect, it } from 'vitest';
import { approvalPage, deviceApprovalFailureMessage } from '../../packages/platform/src/device-approval-page.js';

// Live preview test (2026-12-05): an expired `matrix login` code showed
// "Could not authorize this device. Refresh and try again.", which hides the fix.
describe('device approval failure messages', () => {
  it('says an expired or unknown code expired and how to get a new one', () => {
    for (const [status, code] of [[410, 'expired_token'], [404, 'invalid_user_code']] as const) {
      const message = deviceApprovalFailureMessage(status, code);
      expect(message).toMatch(/expired/);
      expect(message).toContain('matrix login');
    }
  });

  it('tells an expired native desktop sign-in to restart from Matrix OS', () => {
    for (const [status, code] of [[410, 'expired_token'], [404, 'invalid_user_code']] as const) {
      const message = deviceApprovalFailureMessage(status, code, true);
      expect(message).toContain('Start sign-in again from Matrix OS');
      expect(message).not.toContain('matrix login');
    }
    const html = approvalPage('BCDF-GHJK', 'csrf', 'pk_test_x', 'nonce', 'matrixos://auth/callback', 'verified-sig');
    expect(html).toContain('setStatus(deviceApprovalFailureMessage(res.status, failure && failure.error, true));');
  });

  it('names an offline computer and keeps the generic message for everything else', () => {
    expect(deviceApprovalFailureMessage(404, 'computer_unavailable')).toMatch(/offline/);
    expect(deviceApprovalFailureMessage(500, 'server_error')).toBe('Could not authorize this device. Refresh and try again.');
    expect(deviceApprovalFailureMessage(404, { injected: true })).toBe('Could not authorize this device. Refresh and try again.');
  });

  it('runs the same function in the page for a failed approval', () => {
    const html = approvalPage('BCDF-GHJK', 'csrf', 'pk_test_x', 'nonce', null, null);
    expect(html).toContain(deviceApprovalFailureMessage.toString());
    expect(html).toContain('setStatus(deviceApprovalFailureMessage(res.status, failure && failure.error, false));');
  });
});
