import { describe, expect, it } from 'vitest';
import { activityDay, appShareRef, isKnownBotUserAgent, normalizeReferrerHost, siteAppShareRef, visitorHash }
  from '../../packages/platform/src/app-activity/signals.js';

describe('app activity signals', () => {
  it('reduces a Referer to its lower-cased host and buckets missing, same-site and unsupported values as Direct', () => {
    expect(normalizeReferrerHost('https://News.Example.COM/story/42?utm=x#top')).toBe('news.example.com');
    expect(normalizeReferrerHost('http://example.org:8080/a')).toBe('example.org');
    expect(normalizeReferrerHost('https://example.org./')).toBe('example.org');
    for (const direct of [undefined, '', '   ', 'not a url', 'android-app://com.slack/', 'ftp://example.org/file',
      'javascript:alert(1)', 'https://matrix.page/other-site', 'https://www.Matrix.page/x']) {
      expect(normalizeReferrerHost(direct)).toBe('Direct');
    }
    // A host is never longer than DNS allows and never collides with the Direct/Other buckets.
    const long = `${'a'.repeat(63)}.${'b'.repeat(63)}.${'c'.repeat(63)}.${'d'.repeat(70)}.com`;
    expect(normalizeReferrerHost(`https://${long}/`).length).toBeLessThanOrEqual(253);
    expect(normalizeReferrerHost(`https://${'x'.repeat(5000)}.com/`)).toBe('Direct');
  });

  it('skips documented crawlers, previewers and scripts but not ordinary or missing browser agents', () => {
    for (const bot of ['Mozilla/5.0 (compatible; Googlebot/2.1; +http://www.google.com/bot.html)',
      'facebookexternalhit/1.1', 'Slackbot-LinkExpanding 1.0', 'curl/8.4.0', 'python-requests/2.31',
      'Mozilla/5.0 HeadlessChrome/120.0', 'Twitterbot/1.0', 'WhatsApp/2.23']) {
      expect(isKnownBotUserAgent(bot)).toBe(true);
    }
    for (const person of [undefined, '', 'Mozilla/5.0 (Macintosh; Intel Mac OS X 14_0) AppleWebKit/605.1.15 Version/17.0 Safari/605.1.15',
      'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 Chrome/120.0 Safari/537.36']) {
      expect(isKnownBotUserAgent(person)).toBe(false);
    }
  });

  it('hashes a visitor per salt and site without containing the IP or agent', () => {
    const salt = Buffer.alloc(32, 7);
    const other = Buffer.alloc(32, 8);
    const first = visitorHash(salt, 'site-a', '203.0.113.9', 'Agent');
    expect(first).toMatch(/^[a-f0-9]{64}$/);
    expect(first).not.toContain('203');
    expect(visitorHash(salt, 'site-a', '203.0.113.9', 'Agent')).toBe(first);
    expect(visitorHash(other, 'site-a', '203.0.113.9', 'Agent')).not.toBe(first);
    expect(visitorHash(salt, 'site-b', '203.0.113.9', 'Agent')).not.toBe(first);
    // Fields are length-delimited so shifting characters between them changes the hash.
    expect(visitorHash(salt, 'site-a', '203.0.113.9A', 'gent')).not.toBe(first);
  });

  it('names an owner app by its runtime and slug, and days by UTC date', () => {
    expect(appShareRef('vps:6f1c1a52-1111-4222-8333-944444444444', 'tasks')).toBe('vps:6f1c1a52-1111-4222-8333-944444444444/tasks');
    expect(siteAppShareRef('6f1c1a52-1111-4222-8333-944444444444', 'tasks')).toBe('vps:6f1c1a52-1111-4222-8333-944444444444/tasks');
    expect(() => appShareRef('vps:x', '../tasks')).toThrow();
    expect(activityDay(new Date('2026-11-27T23:59:59.999Z'))).toBe('2026-11-27');
    expect(activityDay(new Date('2026-11-28T00:00:00.000Z'))).toBe('2026-11-28');
  });
});
