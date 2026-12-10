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
  const peek = (generation: number) => latest?.generation === generation ? latest.value : undefined;
  const start = (generation: number, read: () => Promise<T>) => {
    if (!latest || latest.generation !== generation || latest.until <= performance.now()) {
      const entry: NonNullable<typeof latest> = { generation, until: Infinity,
        value: peek(generation) };
      latest = entry;
      void read().then(value => { entry.value = value; }).catch((error: unknown) => {
        console.warn('[provider-settings] Optional allowance observation unavailable:', error instanceof Error ? error.name : 'UnknownError');
      }).finally(() => { entry.until = performance.now() + 5000; });
    }
    const entry = latest;
    return () => entry.value;
  };
  return { peek, start };
}

export function createSettingsAllowanceObservations() {
  const codex = recentObservation<CodexNativeAccountObservation>();
  const claude = recentObservation<ClaudeNativeAccountMetadata | null>();
  return (input: {
    generation: number; now: () => Date; options: ProviderSnapshotReadOptions; drivers: AiProviderSnapshotV3['drivers'];
    codex?: CodexNativeAccountMetadataReader; claude?: ClaudeNativeAccountMetadataReader;
  }) => {
    const installed = (id: 'codex' | 'hermes' | 'claude_code') =>
      (!input.options.nativeAccountHarnesses || input.options.nativeAccountHarnesses.includes(id)) &&
      input.drivers.some(driver => driver.id === id && driver.installState === 'installed');
    const usage = input.options.includeNativeAccountUsage !== false;
    const readCodex = (includeUsage: boolean) => timeChatSendStage('codex_identity_observe', () => observeCodexNativeAccount(input.codex, includeUsage));
    const readCodexForSettings = () => {
      const current = codex.peek(input.generation);
      const metadata = current?.metadata;
      const now = +input.now();
      if (metadata && Date.parse(metadata.checkedAt) <= now && Date.parse(metadata.staleAfter) > now
        && (!metadata.usage?.resetsAt || Date.parse(metadata.usage.resetsAt) > now)) return current;
      return readCodex(false);
    };
    const claudeReader = input.claude;
    const readClaude = () => timeChatSendStage('claude_identity', () => claudeReader!(usage));
    const background = input.options.backgroundNativeAccountUsage && usage;
    return {
      codex: !installed('codex') ? undefined : background ? readCodexForSettings : () => readCodex(usage),
      // Start after the response's identity fence. The native reader serializes
      // identity and quota work, so starting quota first can stall the proof.
      startCodexUsage: installed('codex') && input.codex && background
        ? () => { codex.start(input.generation, () => readCodex(true)); } : undefined,
      claude: !installed('claude_code') || !input.claude ? undefined : background ? claude.start(input.generation, readClaude) : readClaude,
      hermesInstalled: installed('hermes'),
    };
  };
}
