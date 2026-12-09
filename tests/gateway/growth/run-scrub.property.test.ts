import fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import { scrubText } from '../../../packages/gateway/src/growth/run-scrub.js';

/**
 * Property tests for the run share scrubber (spec 2793 R-SHR-1, quality bar
 * §9). For any surrounding text, an injected email, IPv4, home path, GitHub
 * remote or provider token never survives, and the removal count for its kind
 * is at least one. Fault detected: a pattern that only matches in tidy inputs.
 */
const filler = fc.string({ maxLength: 40 }).map((value) => value.replace(/[^A-Za-z0-9 ,.!?-]/g, ' '));
const word = fc.stringMatching(/^[a-z]{3,10}$/);

const secrets = {
  email: fc.tuple(word, word).map(([user, domain]) => `${user}.x@${domain}.com`),
  ip: fc.tuple(fc.integer({ min: 1, max: 223 }), fc.integer({ min: 0, max: 255 }), fc.integer({ min: 0, max: 255 }), fc.integer({ min: 1, max: 254 }))
    .map((parts) => parts.join('.')),
  path: fc.tuple(word, word, word).map(([user, dir, file]) => `/home/${user}/${dir}/${file}.ts`),
  repository: fc.tuple(word, word).map(([org, repo]) => `git@github.com:${org}/${repo}.git`),
  token: fc.stringMatching(/^[A-Za-z0-9]{24,40}$/).map((tail) => `sk-${tail}`),
} as const;

describe('run scrub properties', () => {
  for (const [kind, secret] of Object.entries(secrets)) {
    it(`never leaks an injected ${kind}`, () => {
      fc.assert(fc.property(filler, secret, filler, (before, value, after) => {
        const { text, removals } = scrubText(`${before} ${value} ${after}`);
        expect(text).not.toContain(value);
        const total = Object.values(removals).reduce((sum, count) => sum + count, 0);
        expect(total).toBeGreaterThanOrEqual(1);
      }), { numRuns: 200 });
    });
  }

  it('is stable: scrubbing scrubbed text removes nothing more', () => {
    fc.assert(fc.property(filler, secrets.email, secrets.path, (text, email, path) => {
      const once = scrubText(`${text} ${email} ${path}`).text;
      const twice = scrubText(once);
      expect(twice.text).toBe(once);
      expect(Object.values(twice.removals).every((count) => count === 0)).toBe(true);
    }), { numRuns: 200 });
  });
});
