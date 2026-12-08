import { describe, expect, it } from 'vitest';
import type { MilestoneReport } from '../../../packages/contracts/src/growth/index.js';
import {
  ACTIVATION_MIN_WORKING_MS, createActivationDetector, DETECTOR_MAX_TABS, runRefFor,
} from '../../../packages/gateway/src/growth/activation-detector.js';
import { harnessFromTabName } from '../../../packages/gateway/src/growth/harness-identity.js';
import type { TerminalAgentStatus } from '../../../packages/gateway/src/terminal-agent/verbs.js';

/**
 * The four-part activation rule (spec 2793 R-ACT-1) as a table, through the
 * real detector fed hub frames. Faults detected: a vacuous activation from an
 * errored, blocked, zero-length, interrupted, prompt-less or unobserved turn,
 * and an unbounded per-tab map.
 */
const REF = { workspaceId: 'main', tabId: 'tab-1' };

function harness() {
  let now = 1_000_000;
  let sentAt: number | undefined;
  let inputAt: number | undefined;
  const reports: MilestoneReport[] = [];
  const detector = createActivationDetector({
    report: (report) => reports.push(report), now: () => now,
    evidence: { sentAt: () => sentAt, lastInputAt: () => inputAt },
  });
  let seq = 0;
  const frame = (status: TerminalAgentStatus | null) => detector.handle({ type: 'event', seq: ++seq, event: { kind: 'status', ref: REF, status } });
  detector.handle({ type: 'snapshot', seq: ++seq, tabs: [{ ref: REF, name: 'OpenCode', cwd: '~', state: 'live', agentStatus: 'idle' }] });
  return {
    detector, reports, frame,
    advance(ms: number) { now += ms; },
    prompt(kind: 'sent' | 'typed') { if (kind === 'sent') sentAt = now; else inputAt = now; },
    type() { inputAt = now; },
    completed: () => reports.filter((report) => report.milestone === 'agent_task_completed'),
  };
}

describe('activation detector', () => {
  it.each([
    { name: 'prompt, 20 s working, done', prompt: 'typed', ms: 20_000, end: 'done', counts: true },
    { name: 'verb-sent prompt, 15 s working, idle', prompt: 'sent', ms: ACTIVATION_MIN_WORKING_MS, end: 'idle', counts: true },
    { name: 'error ends the turn', prompt: 'typed', ms: 60_000, end: 'error', counts: false },
    { name: 'blocked ends the turn', prompt: 'typed', ms: 60_000, end: 'blocked', counts: false },
    { name: 'zero-length turn', prompt: 'typed', ms: 0, end: 'done', counts: false },
    { name: 'under 15 s', prompt: 'typed', ms: ACTIVATION_MIN_WORKING_MS - 1, end: 'done', counts: false },
    { name: 'no prompt in the session', prompt: null, ms: 60_000, end: 'done', counts: false },
  ] as const)('$name → counts: $counts', ({ prompt, ms, end, counts }) => {
    const h = harness();
    h.advance(1_000);
    if (prompt) h.prompt(prompt);
    h.advance(500);
    h.frame('working');
    h.advance(ms);
    h.frame(end);
    expect(h.completed()).toHaveLength(counts ? 1 : 0);
    if (counts) expect(h.completed()[0]).toMatchObject({ harness: 'opencode', durationSeconds: Math.round(ms / 1000) });
  });

  it('treats keystrokes while working that end in idle as an interrupt, but not ones ending in done', () => {
    const interrupted = harness();
    interrupted.prompt('typed');
    interrupted.frame('working');
    interrupted.advance(30_000);
    interrupted.type();
    interrupted.frame('idle');
    expect(interrupted.completed()).toHaveLength(0);
    const finished = harness();
    finished.prompt('typed');
    finished.frame('working');
    finished.advance(30_000);
    finished.type();
    finished.frame('done');
    expect(finished.completed()).toHaveLength(1);
  });

  it('never counts a turn that was already running when first seen', () => {
    const h = harness();
    h.detector.handle({ type: 'snapshot', seq: 99, tabs: [{ ref: REF, name: 'OpenCode', cwd: '~', state: 'live', agentStatus: 'working' }] });
    h.prompt('typed');
    h.advance(60_000);
    h.frame('done');
    expect(h.completed()).toHaveLength(0);
  });

  it('needs a new prompt for each turn: an old prompt does not count twice', () => {
    const h = harness();
    h.prompt('typed');
    h.frame('working');
    h.advance(20_000);
    h.frame('done');
    h.advance(1_000);
    h.frame('working');
    h.advance(20_000);
    h.frame('done');
    expect(h.completed()).toHaveLength(1);
  });

  it('reports agent_started once per tab', () => {
    const h = harness();
    h.frame('working');
    h.frame('idle');
    h.frame('working');
    expect(h.reports.filter((report) => report.milestone === 'agent_started')).toHaveLength(1);
  });

  it('reports one active day per UTC day from terminal activity', () => {
    const days: string[] = [];
    let now = Date.parse('2026-12-08T10:00:00.000Z');
    const detector = createActivationDetector({ report: () => {}, now: () => now, onActiveDay: (day) => days.push(day),
      evidence: { sentAt: () => undefined, lastInputAt: () => undefined } });
    const status = (seq: number) => detector.handle({ type: 'event', seq, event: { kind: 'status', ref: REF, status: 'working' } });
    status(1); status(2);
    now += 86_400_000;
    status(3);
    expect(days).toEqual(['2026-12-08', '2026-12-09']);
  });

  it('caps the per-tab map at 1,024 entries', () => {
    const h = harness();
    for (let index = 0; index < DETECTOR_MAX_TABS + 50; index += 1) {
      h.detector.handle({ type: 'event', seq: 1000 + index, event: { kind: 'status', ref: { workspaceId: 'main', tabId: `t${index}` }, status: 'idle' } });
    }
    expect(h.detector.size()).toBeLessThanOrEqual(DETECTOR_MAX_TABS);
  });

  it('builds valid run refs and recognises harnesses from tab names', () => {
    expect(runRefFor({ workspaceId: 'w'.repeat(80), tabId: 'tab:9' }, 12)).toMatch(/^[A-Za-z0-9_-]{1,64}$/);
    expect(['OpenCode', 'Claude Code', 'codex', 'Hermes', 'agy', 'pi', 'zsh'].map(harnessFromTabName))
      .toEqual(['opencode', 'claude', 'codex', 'hermes', 'antigravity', 'pi', 'other']);
  });
});
