import { desktopPalette } from '@matrix-os/brand/tokens';
import { describe, expect, it } from 'vitest';
import { ownedConnectPage } from '../../packages/platform/src/owned-machines/connect-page.js';

// Greptile (#3561): onboarding pages take their colors from @matrix-os/brand, not ad-hoc hex values.
describe('owned computer connect page', () => {
  it('uses brand tokens for the card and button colors', () => {
    const html = ownedConnectPage({ code: 'BCDFGHJK', publishableKey: null, nonce: 'n0nce' });
    const styles = html.slice(html.indexOf('<style'), html.indexOf('</style>'));
    const hexColors = styles.match(/#[0-9a-fA-F]{3,8}\b/g) ?? [];
    const brand = new Set(Object.values(desktopPalette).map((value) => value.toLowerCase()));
    expect(hexColors.filter((color) => !brand.has(color.toLowerCase()))).toEqual([]);
  });

  // Live preview test (2026-12-05): an expired code showed a message that did not say how to get a new one.
  it('says an expired code expired and gives the command for a new one', () => {
    const html = ownedConnectPage({ code: 'BCDFGHJK', publishableKey: null, nonce: 'n0nce' });
    expect(html).toContain("not_found: 'This code has expired or is not valid. On the computer, run ' + enrollCommand + ' to get a new code, then enter it here.'");
    expect(html).toContain("var enrollCommand = 'sudo matrix-connect enroll'");
    // On a preview the command names that platform instead of production.
    expect(html).toContain("' --platform ' + window.location.origin");
  });
});
