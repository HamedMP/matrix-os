import { readFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { CODEX_VERIFIED_VERSION } from '../../packages/contracts/src/index.js';
import {
  DEFAULT_DEVELOPER_TOOLS,
  DeveloperToolsSchema,
  defaultDeveloperToolsForServerType,
  developerToolsShellList,
  developerToolsAllowedForServerType,
  parseDeveloperToolsJson,
  resolveProvisioningDeveloperTools,
  serializeDeveloperTools,
} from '../../packages/platform/src/developer-tools.js';

describe('developer tool selection schema', () => {
  it('accepts the four v1 developer tool ids', () => {
    expect(DeveloperToolsSchema.parse(['codex', 'claude-code', 'opencode', 'pi'])).toEqual([
      'codex',
      'claude-code',
      'opencode',
      'pi',
    ]);
  });

  it('offers Antigravity as an opt-in tool that is never preinstalled by default', () => {
    expect(DeveloperToolsSchema.parse(['antigravity', 'codex'])).toEqual(['codex', 'antigravity']);
    expect(DEFAULT_DEVELOPER_TOOLS).toEqual(['codex', 'claude-code', 'opencode', 'pi']);
    expect(parseDeveloperToolsJson(null)).not.toContain('antigravity');
    expect(defaultDeveloperToolsForServerType('cpx42')).not.toContain('antigravity');
    expect(developerToolsShellList(['antigravity', 'pi'])).toBe('pi antigravity');
  });

  it('rejects unknown developer tool ids', () => {
    expect(() => DeveloperToolsSchema.parse(['codex', 'cursor'])).toThrow();
  });

  it('defaults omitted or malformed persisted values to all tools', () => {
    expect(parseDeveloperToolsJson(null)).toEqual(DEFAULT_DEVELOPER_TOOLS);
    expect(parseDeveloperToolsJson('not-json')).toEqual(DEFAULT_DEVELOPER_TOOLS);
  });

  it('round-trips an explicit empty selection without restoring defaults', () => {
    expect(DeveloperToolsSchema.parse([])).toEqual([]);
    expect(serializeDeveloperTools([])).toBe('[]');
    expect(parseDeveloperToolsJson('[]')).toEqual([]);
  });

  it('resolves explicit and checkout selections while preserving omission', () => {
    expect(resolveProvisioningDeveloperTools([], ['codex'])).toEqual([]);
    expect(resolveProvisioningDeveloperTools(undefined, ['pi'])).toEqual(['pi']);
    expect(resolveProvisioningDeveloperTools(undefined, undefined)).toBeUndefined();
  });

  it('deduplicates and serializes selected tools in canonical order', () => {
    expect(serializeDeveloperTools(['pi', 'codex', 'pi'])).toBe('["codex","pi"]');
  });

  it('enforces the CPX22 preinstall limit while leaving larger machines unrestricted', () => {
    expect(developerToolsAllowedForServerType('cpx22', [])).toBe(true);
    expect(developerToolsAllowedForServerType('CPX22', ['codex'])).toBe(true);
    expect(developerToolsAllowedForServerType('cpx22', ['codex', 'pi'])).toBe(false);
    expect(developerToolsAllowedForServerType('cpx42', DEFAULT_DEVELOPER_TOOLS)).toBe(true);
    expect(defaultDeveloperToolsForServerType('cpx22')).toEqual(['codex']);
    expect(defaultDeveloperToolsForServerType('cpx42')).toEqual(DEFAULT_DEVELOPER_TOOLS);
  });

  it('pins fresh Codex installs and validates the newly installed executable', async () => {
    const toolPack = await readFile(fileURLToPath(new URL(
      '../../distro/customer-vps/host-bin/matrix-install-tool-pack',
      import.meta.url,
    )), 'utf8');
    const developerTools = await readFile(fileURLToPath(new URL(
      '../../distro/customer-vps/host-bin/matrix-install-developer-tools',
      import.meta.url,
    )), 'utf8');

    expect(toolPack).toContain(`CODEX_VERSION="${CODEX_VERIFIED_VERSION}"`);
    expect(toolPack).toContain('"@openai/codex@${CODEX_VERSION}"');
    expect(developerTools).toContain(`CODEX_VERSION="${CODEX_VERIFIED_VERSION}"`);
    expect(developerTools).toContain('codex_version_at_least "$CODEX_VERSION"');
  });
});
