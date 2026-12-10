import { describe, expect, it } from 'vitest';
import { developerToolsAuthScript } from '../../packages/platform/src/auth-page-developer-tools.js';
import { DEFAULT_DEVELOPER_TOOLS, DEVELOPER_TOOL_IDS } from '../../packages/platform/src/developer-tools.js';

describe('pre-VPS Default installs script data', () => {
  it('derives the offered tools and defaults from the platform list, with an inline mark for each', () => {
    const script = developerToolsAuthScript();
    const values = new Function(`${script}; return { availableDeveloperTools, defaultDeveloperTools, developerToolNames, developerToolLogos };`)() as {
      availableDeveloperTools: string[]; defaultDeveloperTools: string[]; developerToolNames: Record<string, string>; developerToolLogos: Record<string, string>;
    };
    expect(values.availableDeveloperTools).toEqual([...DEVELOPER_TOOL_IDS]);
    expect(values.defaultDeveloperTools).toEqual(DEFAULT_DEVELOPER_TOOLS);
    for (const tool of DEVELOPER_TOOL_IDS) {
      expect(values.developerToolNames[tool]).toBeTruthy();
      expect(values.developerToolLogos[tool]).toMatch(/^<svg [^>]*>/);
      expect(values.developerToolLogos[tool]).not.toMatch(/<script|\son\w+=|https?:\/\/(?!www\.w3\.org)/i);
    }
  });

  it('cannot close the inline script element', () => {
    expect(developerToolsAuthScript()).not.toContain('</');
  });
});
