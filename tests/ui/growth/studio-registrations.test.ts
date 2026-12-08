import { describe, expect, it } from 'vitest';
import { shellBanners, studioCommands, visibleEntries } from '../../../packages/ui/src/studio/registry/index.js';
import { registerGrowthStudioSurfaces } from '../../../packages/ui/src/growth/studio-registrations.js';

/** WS-16 Studio mounts are flag-gated and removable (D8). Fault: growth UI visible with studio_v2_growth off. */
describe('growth Studio registrations', () => {
  it('registers the celebration banner behind studio_v2_growth and unregisters cleanly', () => {
    const off = registerGrowthStudioSurfaces();
    expect(visibleEntries(shellBanners.list(), () => false).some((entry) => entry.id === 'growth-activation-celebration')).toBe(false);
    expect(visibleEntries(shellBanners.list(), (flag) => flag === 'studio_v2_growth').some((entry) => entry.id === 'growth-activation-celebration')).toBe(true);
    expect(visibleEntries(studioCommands.list(), (flag) => flag === 'studio_v2_growth').map((entry) => entry.title)).toContain('Start an agent');
    expect(visibleEntries(shellBanners.list(), () => false).some((entry) => entry.id === 'growth-first-agent')).toBe(false);
    off();
    expect(studioCommands.list().some((entry) => entry.id === 'growth-start-agent')).toBe(false);
    expect(shellBanners.list().some((entry) => entry.id === 'growth-activation-celebration')).toBe(false);
  });
});
