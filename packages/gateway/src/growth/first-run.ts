import { sql, type Kysely } from 'kysely';
import type { TerminalRef } from '@matrix-os/contracts';
import type { FirstRunHarness, FirstRunState, RuntimeGrowthState } from '@matrix-os/contracts/growth';
import type { GrowthPlatformClient } from './platform-client.js';

/**
 * 81.4 first-run card state and Start (spec 2793 R-FR-1..5). Eligibility: the
 * platform says this owner is on the free plan and not activated (cached 60 s;
 * unknown hides the card, never shows a wrong one), and the owner has not
 * dismissed it (durable, owner database). Start opens a visible terminal tab in
 * the `main` workspace that installs the harness first when it is missing,
 * like the Terminal + menu (25.1), then runs it.
 */
const STATE_TTL_MS = 60_000;
const NODE_PREFIX = '${MATRIX_NODE_PREFIX:-/opt/matrix/runtime/node}';

export const FIRST_RUN_LAUNCH: Record<FirstRunHarness, { name: string; command: string; npmPackage: string }> = {
  opencode: { name: 'OpenCode', command: 'opencode', npmPackage: 'opencode-ai' },
  claude: { name: 'Claude Code', command: 'claude', npmPackage: '@anthropic-ai/claude-code' },
  codex: { name: 'Codex', command: 'codex', npmPackage: '@openai/codex' },
};

/** The visible tab's command: install in front of the person if missing, then run. Fixed strings only. */
export function firstRunArgv(harness: FirstRunHarness): string[] {
  const { command, npmPackage } = FIRST_RUN_LAUNCH[harness];
  return ['bash', '-lc', `command -v ${command} >/dev/null 2>&1 || npm install -g --prefix "${NODE_PREFIX}" ${npmPackage}; exec ${command}`];
}

export async function bootstrapFirstRun(db: Kysely<any>): Promise<void> {
  await sql`CREATE TABLE IF NOT EXISTS growth_first_run_dismissals (
    owner_id TEXT PRIMARY KEY CHECK (owner_id ~ '^[A-Za-z0-9_-]+$' AND length(owner_id) <= 256),
    dismissed_at TIMESTAMPTZ NOT NULL DEFAULT now()
  )`.execute(db);
}

export interface FirstRunService {
  state(ownerId: string): Promise<FirstRunState>;
  dismiss(ownerId: string): Promise<void>;
  /** ⌘K "Start an agent" reopens the card (R-FR-4). */
  reopen(ownerId: string): Promise<void>;
  start(harness: FirstRunHarness): Promise<TerminalRef>;
}

export function createFirstRunService(input: {
  db: Kysely<any>;
  platform: GrowthPlatformClient | undefined;
  run: ((input: { name: string; cwd: string; argv: string[] }) => Promise<{ ref: TerminalRef }>) | undefined;
  homePath: string;
  sleepAfterMinutes?: number;
  now?: () => number;
}): FirstRunService {
  const now = input.now ?? Date.now;
  let cached: { at: number; value: RuntimeGrowthState } | undefined;

  async function platformState(): Promise<RuntimeGrowthState | undefined> {
    if (cached && now() - cached.at < STATE_TTL_MS) return cached.value;
    if (!input.platform?.runtimeState) return undefined;
    try {
      const value = await input.platform.runtimeState();
      cached = { at: now(), value };
      return value;
    } catch (error: unknown) {
      void error;
      return cached?.value;
    }
  }

  return {
    async state(ownerId) {
      const dismissed = await sql<{ owner_id: string }>`SELECT owner_id FROM growth_first_run_dismissals WHERE owner_id = ${ownerId}`
        .execute(input.db);
      if (dismissed.rows.length > 0) return { visible: false, reason: 'dismissed' };
      const state = await platformState();
      if (!state) return { visible: false, reason: 'unknown' };
      if (!state.free) return { visible: false, reason: 'not_free' };
      if (state.activated) return { visible: false, reason: 'activated' };
      return { visible: true, ...(input.sleepAfterMinutes ? { sleepAfterMinutes: input.sleepAfterMinutes } : {}) };
    },
    async dismiss(ownerId) {
      await sql`INSERT INTO growth_first_run_dismissals (owner_id) VALUES (${ownerId}) ON CONFLICT (owner_id) DO NOTHING`.execute(input.db);
    },
    async reopen(ownerId) {
      await sql`DELETE FROM growth_first_run_dismissals WHERE owner_id = ${ownerId}`.execute(input.db);
    },
    async start(harness) {
      if (!input.run) throw new Error('terminal runtime unavailable');
      const result = await input.run({ name: FIRST_RUN_LAUNCH[harness].name, cwd: input.homePath, argv: firstRunArgv(harness) });
      return result.ref;
    },
  };
}
