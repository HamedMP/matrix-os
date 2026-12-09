import type { AiProviderSnapshotV3 } from '@matrix-os/contracts';
import { timeChatSendStage } from '../chat/send-timing.js';
import type { ClaudeNativeAccountMetadata, ClaudeNativeAccountMetadataReader } from './claude-native-account-metadata.js';
import type { CodexNativeAccountMetadataReader, CodexNativeAccountObservation } from './codex-native-account-metadata.js';
import { observeCodexNativeAccount } from './codex-native-observation.js';
import type { ProviderSnapshotReadOptions } from './snapshot-read-options.js';

// One observation per collector and owner store. Its bound identity still has to
// pass the store's live principal verification before any details are projected.
function recentObservation<T>() {
  let latest: { generation: number; until: number; value?: T } | undefined;
  return (generation: number, read: () => Promise<T>) => {
    if (!latest || latest.generation !== generation || latest.until <= performance.now()) {
      const entry: NonNullable<typeof latest> = { generation, until: Infinity,
        value: latest?.generation === generation ? latest.value : undefined };
      latest = entry;
      void read().then(value => { entry.value = value; }).catch((error: unknown) => {
        console.warn('[provider-settings] Optional allowance observation unavailable:', error instanceof Error ? error.name : 'UnknownError');
      }).finally(() => { entry.until = performance.now() + 5000; });
    }
    const entry = latest;
    return () => entry.value;
  };
}

export function createSettingsAllowanceObservations() {
  const codex = recentObservation<CodexNativeAccountObservation>();
  const claude = recentObservation<ClaudeNativeAccountMetadata | null>();
  return (input: {
    generation: number; options: ProviderSnapshotReadOptions; drivers: AiProviderSnapshotV3['drivers'];
    codex?: CodexNativeAccountMetadataReader; claude?: ClaudeNativeAccountMetadataReader;
  }) => {
    const installed = (id: 'codex' | 'hermes' | 'claude_code') =>
      (!input.options.nativeAccountHarnesses || input.options.nativeAccountHarnesses.includes(id)) &&
      input.drivers.some(driver => driver.id === id && driver.installState === 'installed');
    const usage = input.options.includeNativeAccountUsage !== false;
    const readCodex = () => timeChatSendStage('codex_identity_observe', () => observeCodexNativeAccount(input.codex, usage));
    const claudeReader = input.claude;
    const readClaude = () => timeChatSendStage('claude_identity', () => claudeReader!(usage));
    const background = input.options.backgroundNativeAccountUsage && usage;
    return {
      codex: !installed('codex') ? undefined : background ? codex(input.generation, readCodex) : readCodex,
      claude: !installed('claude_code') || !input.claude ? undefined : background ? claude(input.generation, readClaude) : readClaude,
      hermesInstalled: installed('hermes'),
    };
  };
}
