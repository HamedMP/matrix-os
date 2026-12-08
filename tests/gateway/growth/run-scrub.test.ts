import { describe, expect, it } from 'vitest';
import { summarizeRemovals } from '../../../packages/contracts/src/growth/index.js';
import { RestrictedMaterialError, scrubSteps, scrubText } from '../../../packages/gateway/src/growth/run-scrub.js';

/**
 * Run share scrubbing (spec 2793 R-SHR-1). Faults detected: a path,
 * repository, known name, email, token, IP or host reaching a public page; a
 * removal count that disagrees with the placeholders; and Google or Drive
 * material published instead of refused.
 */
describe('run scrub', () => {
  it('replaces each kind with a typed placeholder and counts it', () => {
    const { text, removals } = scrubText(
      'Fixed /home/ava/work/billing-api/src/refunds.ts and ~/notes/todo.md; pushed to git@github.com:ava/billing-api.git; '
      + 'mailed ava.lee@example.com; key sk-abcdefghijklmnopqrstuvwxyz123456; hit 10.0.0.12 and api.internal.example.com; asked Ava Lee',
      { knownNames: ['Ava Lee'], repositories: ['billing-api'] },
    );
    expect(text).not.toMatch(/ava\.lee|\/home\/ava|notes\/todo|github\.com|sk-abc|10\.0\.0\.12|example\.com|Ava Lee|billing-api/);
    expect(removals).toEqual({ path: 2, repository: 1, name: 1, email: 1, token: 1, host: 1, ip: 1 });
    expect(text).toContain('[file path removed]');
    expect(text).toContain('[repository removed]');
    expect(summarizeRemovals(removals)).toBe('2 paths, 1 repository, 1 name, 1 email, 1 secret, 1 host, 1 address');
  });

  it('refuses Google and Drive material instead of scrubbing it', () => {
    expect(() => scrubText('summarised 12 Gmail threads')).toThrow(RestrictedMaterialError);
    expect(() => scrubSteps(['opened https://docs.google.com/document/d/abc'])).toThrow(RestrictedMaterialError);
  });

  it('strips terminal escapes and bounds each step to 280 characters', () => {
    const { steps, removals } = scrubSteps(['\u001b[32m✓ 48 passed\u001b[0m', '', 'step words '.repeat(40)]);
    expect(steps[0]).toBe('✓ 48 passed');
    expect(steps).toHaveLength(2);
    expect(steps[1]).toHaveLength(280);
    expect(summarizeRemovals(removals)).toBe('Nothing private found');
  });

  it('leaves ordinary text alone', () => {
    expect(scrubText('Ran bun run test -- refunds: 1 failed, then fixed null customer').text)
      .toBe('Ran bun run test -- refunds: 1 failed, then fixed null customer');
  });
});
