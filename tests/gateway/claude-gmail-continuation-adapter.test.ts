import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { createClaudeChatProviderAdapter } from '../../packages/gateway/src/chat/claude-provider-adapter.js';
import { GMAIL_CONTINUATION_DENIED } from '../../packages/gateway/src/chat/claude-gmail-route.js';

// ENG-355 review: a later Claude turn in a Gmail-bearing chat must not send that saved data to an
// unapproved route. The check runs before the CLI launches.
const roots: string[] = [];
afterEach(async () => { await Promise.all(roots.splice(0).map(root => rm(root, { recursive: true, force: true }))); });
const input = (model: string) => ({ owner: { type: 'personal' as const, ownerId: 'owner_1' }, chatId: 'chat_1', turnId: 'turn_1', runId: 'run_1',
  prompt: 'Summarize that email again', parts: [{ type: 'text' as const, text: 'Summarize that email again' }],
  selection: { instanceId: 'claude_code_default', model }, interactionMode: 'default', permissionMode: 'full_access', signal: new AbortController().signal });

describe('Claude Code continuation in a Gmail-bearing chat', () => {
  it('fails the turn with a safe, actionable error before spawning the CLI', async () => {
    const homePath = await mkdtemp(join(tmpdir(), 'claude-continuation-')); roots.push(homePath);
    const spawnFn = vi.fn();
    const continuation = { continuationState: vi.fn(async () => 'gmail' as const), admitContinuation: vi.fn(), recordTranscript: vi.fn() };
    const adapter = createClaudeChatProviderAdapter({ homePath, spawnFn, resolveCredentialLaunch: async () => ({ env: { HOME: homePath } }),
      gmailChatContinuation: continuation });
    const events = [];
    for await (const event of adapter.start(input('opus') as never)) events.push(event);
    expect(events).toEqual([{ type: 'run.completed', outcome: 'failed', error: GMAIL_CONTINUATION_DENIED }]);
    expect(spawnFn).not.toHaveBeenCalled();
    expect(continuation.admitContinuation).not.toHaveBeenCalled();
  });
});
