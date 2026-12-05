import { join } from "node:path";
import { GuardianHandleSchema, GuardianOwnerIdSchema } from "@matrix-os/contracts/onboarding-guardian";
import { createJsonlTailer } from "./file-tail.js";
import { startJournalFollower, type JournalFollowerOptions, type WatcherLine } from "./journal.js";
import { createGuardianReporter } from "./reporter.js";
import { createRuleState, evaluateLine } from "./rules.js";
import { cleanStaleWindowTemps, createWindowController, readWindowFile, writeWindowFile } from "./window.js";

/**
 * Composition of the VPS guardian watcher: window lookup, journald and jsonl
 * readers, rules, and the platform reporter. Every dependency with side
 * effects is injected so tests run without journalctl or a network.
 */

const TAIL_INTERVAL_MS = 5_000;
const RETRY_INTERVAL_MS = 60_000;

export interface WatcherConfig {
  platformUrl: string;
  handle: string;
  token: string;
  clerkUserId: string;
  home: string;
}

export interface WatcherDeps {
  env: NodeJS.ProcessEnv;
  spawn: JournalFollowerOptions["spawn"];
  fetchImpl?: typeof fetch;
  now: () => number;
  log: (message: string) => void;
  exit: (code: number) => void;
}

export function readWatcherConfig(env: NodeJS.ProcessEnv): WatcherConfig | null {
  const handle = GuardianHandleSchema.safeParse(env.MATRIX_HANDLE);
  const owner = GuardianOwnerIdSchema.safeParse(env.MATRIX_CLERK_USER_ID);
  const token = env.UPGRADE_TOKEN ?? "";
  let platformUrl: URL;
  try {
    platformUrl = new URL(env.PLATFORM_INTERNAL_URL ?? "");
  } catch (err: unknown) {
    if (err instanceof TypeError) return null;
    throw err;
  }
  if (platformUrl.protocol !== "https:" && platformUrl.protocol !== "http:") return null;
  if (!handle.success || !owner.success || token.length === 0 || token.length > 512) return null;
  return {
    platformUrl: platformUrl.toString(),
    handle: handle.data,
    token,
    clerkUserId: owner.data,
    home: env.MATRIX_HOME || "/home/matrix/home",
  };
}

export async function runWatcher(deps: WatcherDeps): Promise<{ stop(): void } | null> {
  const config = readWatcherConfig(deps.env);
  if (!config) {
    deps.log("not configured; exiting");
    deps.exit(0);
    return null;
  }
  const windowPath = join(config.home, "system", "guardian", "window.json");
  const intervals: Array<ReturnType<typeof setInterval>> = [];
  let follower: { stop(): void } | null = null;
  let stopped = false;
  const stop = () => {
    if (stopped) return;
    stopped = true;
    for (const interval of intervals) clearInterval(interval);
    follower?.stop();
  };
  const finish = (code: number) => {
    stop();
    deps.log(`window over; exiting ${code}`);
    deps.exit(code);
  };

  const windows = createWindowController({
    now: deps.now,
    firstStartedAt: deps.now(),
    persist: (endsAt) => writeWindowFile(windowPath, endsAt),
    exit: finish,
    log: deps.log,
  });

  try {
    await cleanStaleWindowTemps(join(config.home, "system", "guardian"));
  } catch (err: unknown) {
    deps.log(`guardian directory unusable: ${err instanceof Error ? err.name : "UnknownError"}`);
  }

  let known: number | null = null;
  try {
    known = await readWindowFile(windowPath);
  } catch (err: unknown) {
    deps.log(`window file unreadable: ${(err as NodeJS.ErrnoException).code ?? "unknown"}`);
  }
  if (known !== null && known <= deps.now()) {
    finish(0);
    return null;
  }

  let confirmed = false;
  const reporter = createGuardianReporter({
    baseUrl: config.platformUrl,
    handle: config.handle,
    token: config.token,
    fetchImpl: deps.fetchImpl,
    log: deps.log,
    onWindow: async (windowEndsAt) => {
      confirmed = true;
      await windows.update(windowEndsAt);
    },
  });

  const lookup = await reporter.fetchWindow();
  if (lookup.ok) {
    confirmed = true;
    await windows.update(lookup.windowEndsAt);
  } else {
    deps.log("platform unreachable; watching with the last known window");
    await windows.provisional(known);
  }
  if (stopped) return null;

  const state = createRuleState({ handle: config.handle, clerkUserId: config.clerkUserId });
  const onLine = (line: WatcherLine) => {
    if (stopped) return;
    const summary = evaluateLine(state, line);
    if (!summary) return;
    reporter.enqueue(summary);
    reporter.flush().catch((err: unknown) => deps.log(`report failed: ${err instanceof Error ? err.name : "UnknownError"}`));
  };

  follower = startJournalFollower({ spawn: deps.spawn, onLine, log: deps.log, now: deps.now });
  const tailer = createJsonlTailer({ dir: join(config.home, "system", "logs"), onLine, now: deps.now, log: deps.log });
  let polling = false;
  const poll = () => {
    if (polling || stopped) return;
    polling = true;
    tailer.poll()
      .catch((err: unknown) => deps.log(`log tail failed: ${err instanceof Error ? err.name : "UnknownError"}`))
      .finally(() => { polling = false; });
  };
  poll();
  intervals.push(setInterval(poll, TAIL_INTERVAL_MS));
  intervals.push(setInterval(() => {
    if (windows.check()) return;
    void (async () => {
      if (!confirmed) {
        const retry = await reporter.fetchWindow();
        if (retry.ok) {
          confirmed = true;
          await windows.update(retry.windowEndsAt);
        }
      }
      if (!stopped) await reporter.flush();
    })().catch((err: unknown) => deps.log(`retry failed: ${err instanceof Error ? err.name : "UnknownError"}`));
  }, RETRY_INTERVAL_MS));
  return { stop };
}
