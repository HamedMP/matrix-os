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
});
