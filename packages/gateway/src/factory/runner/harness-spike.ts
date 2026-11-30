/**
 * The harness idle-signal spike (spec 2730 "Agent idle signal", task B1): start
 * a harness, watch it report `working` then `idle`, type a message while it is
 * working, and check that the message was acted on and the agent went idle
 * again. The procedure runs over a small port so the live script
 * (`scripts/factory/harness-spike.ts`) and unit tests share it.
 *
 * Markers are computed by the agent (`$((40+2))spike` prints `42spike`), so the
 * typed text itself never satisfies a check.
 */
import type { TerminalRef } from "@matrix-os/contracts";
import type { FactoryHarness } from "@matrix-os/contracts/factory";
import type { HarnessSpikeObservation } from "./harness-support.js";
import type { FactoryTabStatus } from "./terminal-port.js";

export interface HarnessSpikePort {
  /** Start the harness with `firstTask` as its first message. */
  start(harness: FactoryHarness, firstTask: string): Promise<{ ref: TerminalRef; firstMessageSent: boolean }>;
  status(ref: TerminalRef): Promise<FactoryTabStatus>;
  screen(ref: TerminalRef): Promise<string>;
  send(ref: TerminalRef, text: string): Promise<void>;
  stop(ref: TerminalRef): Promise<void>;
}

export const SPIKE_FIRST_TASK = "Run this shell command and wait for it to finish: sleep 20 && echo $((40+2))spike . Then stop and wait.";
export const SPIKE_TYPED_TASK = "Next, run this shell command: echo $((50+5))spike . Then stop and wait.";
export const SPIKE_FIRST_MARKER = "42spike";
export const SPIKE_TYPED_MARKER = "55spike";

export interface HarnessSpikeOptions {
  port: HarnessSpikePort;
  harness: FactoryHarness;
  now?: () => number;
  sleep?: (ms: number) => Promise<void>;
  pollMs?: number;
  /** Longest wait for each phase (working, idle). */
  phaseTimeoutMs?: number;
  log?: (line: string) => void;
}

/** The terminal runtime reports a completed turn as `done`; both mean the agent waits for input. */
const isTurnOver = (status: FactoryTabStatus) => status === "idle" || status === "done";

export async function runHarnessSpike(options: HarnessSpikeOptions): Promise<HarnessSpikeObservation> {
  const now = options.now ?? Date.now;
  const sleep = options.sleep ?? ((ms: number) => new Promise<void>((resolve) => { setTimeout(resolve, ms); }));
  const pollMs = options.pollMs ?? 500;
  const phaseTimeoutMs = options.phaseTimeoutMs ?? 120_000;
  const log = options.log ?? (() => undefined);
  const observation: HarnessSpikeObservation = {
    harness: options.harness, started: false, reportedWorking: false, reportedIdle: false,
    typedWhileWorkingHandled: false, idleAfterTypedMessage: false,
  };

  async function waitFor(ref: TerminalRef, test: (status: FactoryTabStatus, screen: string) => boolean): Promise<boolean> {
    const deadline = now() + phaseTimeoutMs;
    while (now() < deadline) {
      const status = await options.port.status(ref);
      if (status === "exited") return false;
      if (test(status, await options.port.screen(ref))) return true;
      await sleep(pollMs);
    }
    return false;
  }

  const started = await options.port.start(options.harness, SPIKE_FIRST_TASK);
  const ref = started.ref;
  try {
    observation.started = started.firstMessageSent;
    if (!observation.started) return observation;
    log("started; waiting for working");
    observation.reportedWorking = await waitFor(ref, (status) => status === "working");
    if (!observation.reportedWorking) return observation;
    log("working; typing a message");
    await options.port.send(ref, SPIKE_TYPED_TASK);
    observation.reportedIdle = await waitFor(ref, (status, screen) => isTurnOver(status) && screen.includes(SPIKE_FIRST_MARKER));
    if (!observation.reportedIdle) return observation;
    log("idle after the first turn; waiting for the typed message");
    // A harness may handle the typed message in the same turn or queue it for the next one.
    observation.typedWhileWorkingHandled = await waitFor(ref, (_status, screen) => screen.includes(SPIKE_TYPED_MARKER));
    if (!observation.typedWhileWorkingHandled) return observation;
    observation.idleAfterTypedMessage = await waitFor(ref, isTurnOver);
    return observation;
  } finally {
    await options.port.stop(ref).catch((error: unknown) => {
      log(`stop failed: ${error instanceof Error ? error.name : "unknown"}`);
    });
  }
}
