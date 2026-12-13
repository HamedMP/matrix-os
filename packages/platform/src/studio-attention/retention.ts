import type { PlatformDB } from '../db.js';
import { createStudioAttentionRepository } from './repository.js';

export function startStudioAttentionSweep(db: PlatformDB) {
  const repository = createStudioAttentionRepository(db.kysely);
  let running: Promise<void> | undefined;
  const timer = setInterval(() => {
    if (running) return;
    running = repository.sweepExpiredEvents().then(() => undefined).catch((error: unknown) => {
      console.warn('[studio-attention] undo retention failed', error instanceof Error ? error.name : 'UnknownError');
    }).finally(() => { running = undefined; });
  }, 60 * 60_000);
  timer.unref();
  return { stop: () => { clearInterval(timer); return running; } };
}
