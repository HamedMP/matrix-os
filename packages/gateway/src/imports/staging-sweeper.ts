/**
 * Removes staged import jobs older than 24 h (spec 2793 D2, resource
 * management). Symlinks are never followed or removed, only job directories
 * named like generated ids are touched, and the timer stops on shutdown.
 */
import { lstat, readdir, rm } from 'node:fs/promises';
import { join } from 'node:path';

export const STAGING_TTL_MS = 24 * 60 * 60 * 1000;
const JOB_ID = /^[a-f0-9]{32}$/;

export interface StagingSweeper {
  sweep(): Promise<number>;
  start(): void;
  stop(): void;
}

export function createStagingSweeper(options: {
  root: string;
  now?: () => number;
  intervalMs?: number;
  log?: (message: string) => void;
}): StagingSweeper {
  const now = options.now ?? Date.now;
  const log = options.log ?? ((message: string) => console.warn(message));
  let timer: NodeJS.Timeout | undefined;
  let stopped = false;

  async function sweep(): Promise<number> {
    let names: string[];
    try {
      names = await readdir(options.root);
    } catch (error: unknown) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') return 0;
      throw error;
    }
    let removed = 0;
    for (const name of names) {
      if (stopped) break;
      if (!JOB_ID.test(name)) continue;
      const path = join(options.root, name);
      const info = await lstat(path);
      if (info.isSymbolicLink() || !info.isDirectory()) continue;
      if (now() - info.mtimeMs < STAGING_TTL_MS) continue;
      await rm(path, { recursive: true, force: true });
      removed += 1;
    }
    return removed;
  }

  return {
    sweep,
    start() {
      if (timer || stopped) return;
      const run = () => {
        void sweep().catch((error: unknown) => {
          log(`[growth] import staging sweep failed: ${error instanceof Error ? error.name : 'unknown'}`);
        });
      };
      run();
      timer = setInterval(run, options.intervalMs ?? 60 * 60 * 1000);
      timer.unref();
    },
    stop() {
      stopped = true;
      if (timer) clearInterval(timer);
      timer = undefined;
    },
  };
}
