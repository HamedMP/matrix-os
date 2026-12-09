import { describe, expect, it } from 'vitest';
import { ACCOUNT_DELETION_GRACE_DAYS, accountDeletionGraceWords } from '@matrix-os/contracts/lifecycle';
import { ACCOUNT_DELETION_GRACE_MS } from '../../../packages/platform/src/account-deletion/types.js';
import { getAccountDeletionPage } from '../../../packages/platform/src/account-deletion/page.js';

// Spec 2792 LC-22 / open question 27a: one 7-day grace period for the
// scheduler and every page. Fault caught: the page promising one deadline
// while the scheduler uses another.
describe('account deletion grace period', () => {
  it('is seven days everywhere', () => {
    expect(ACCOUNT_DELETION_GRACE_DAYS).toBe(7);
    expect(ACCOUNT_DELETION_GRACE_MS).toBe(7 * 24 * 60 * 60 * 1000);
    const page = getAccountDeletionPage({ nonce: 'n' });
    expect(page).toContain('Deletion starts after <strong>seven days</strong>');
    expect(page).toContain('seven-day grace period');
    expect(page).not.toMatch(/five/);
  });

  it('words other lengths honestly', () => {
    expect(accountDeletionGraceWords(1)).toEqual({ days: 'one day', adjective: 'one-day' });
    expect(accountDeletionGraceWords(14)).toEqual({ days: '14 days', adjective: '14-day' });
  });
});
