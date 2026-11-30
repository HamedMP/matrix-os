/**
 * Which harnesses may run factory roles (spec 2730 "Agent idle signal"). A
 * harness qualifies only after the live spike (`scripts/factory/harness-spike.ts`)
 * showed that it reports `working` then `idle` through the terminal agent
 * status (spec 2692) and keeps input typed while it is working. Results are
 * recorded here by hand after each run of the script; a harness without a
 * passing record is not offered.
 */
import { FACTORY_HARNESSES, type FactoryHarness } from "@matrix-os/contracts/factory";

/** What one spike run observed for a harness. */
export interface HarnessSpikeObservation {
  harness: FactoryHarness;
  /** The tab started and took the first message. */
  started: boolean;
  /** `working` was reported after the first message. */
  reportedWorking: boolean;
  /** `idle` was reported after the turn ended. */
  reportedIdle: boolean;
  /** A message typed while `working` was acted on in a later turn (its marker appeared). */
  typedWhileWorkingHandled: boolean;
  /** The agent reached `idle` again after handling the typed message. */
  idleAfterTypedMessage: boolean;
}

export type HarnessSpikeVerdict = "supported" | "unsupported" | "untested";

export interface HarnessSpikeRecord {
  verdict: HarnessSpikeVerdict;
  /** ISO date of the live run, when there was one. */
  checkedAt?: string;
  /** Harness version the run used. */
  version?: string;
  note: string;
}

/** A harness passes only when every observation held. */
export function harnessPassesSpike(observation: HarnessSpikeObservation): boolean {
  return observation.started
    && observation.reportedWorking
    && observation.reportedIdle
    && observation.typedWhileWorkingHandled
    && observation.idleAfterTypedMessage;
}

/** The first failing check, for the script's report. */
export function harnessSpikeFailure(observation: HarnessSpikeObservation): string | null {
  if (!observation.started) return "did not start or take the first message";
  if (!observation.reportedWorking) return "never reported working";
  if (!observation.reportedIdle) return "never reported idle after its turn";
  if (!observation.typedWhileWorkingHandled) return "dropped a message typed while working";
  if (!observation.idleAfterTypedMessage) return "did not return to idle after the typed message";
  return null;
}

/**
 * Recorded spike results. Update a row only from a live run of
 * `scripts/factory/harness-spike.ts` on a factory computer, with its date and
 * harness version. Until then every harness is `untested`, and untested
 * harnesses are not supported.
 */
export const HARNESS_SPIKE_RESULTS: Readonly<Record<FactoryHarness, HarnessSpikeRecord>> = {
  claude: { verdict: "untested", note: "Live spike not run yet." },
  codex: { verdict: "untested", note: "Live spike not run yet." },
  opencode: { verdict: "untested", note: "Live spike not run yet." },
  pi: { verdict: "untested", note: "Live spike not run yet." },
};

export function supportedHarnessesFrom(results: Readonly<Record<FactoryHarness, HarnessSpikeRecord>>): readonly FactoryHarness[] {
  return FACTORY_HARNESSES.filter((harness) => results[harness]?.verdict === "supported");
}

/** Harnesses factory roles may use on this build. */
export const SUPPORTED_FACTORY_HARNESSES: readonly FactoryHarness[] = Object.freeze(supportedHarnessesFrom(HARNESS_SPIKE_RESULTS));

/**
 * Local test mode (development gateways and preview computers) may run these
 * before their spike is recorded; each run says so in its thread. Factory
 * computers still use only `SUPPORTED_FACTORY_HARNESSES`.
 */
export const LOCAL_TEST_HARNESSES: readonly FactoryHarness[] = Object.freeze(["claude", "codex"] as FactoryHarness[]);

/** The harnesses a runner may start: recorded passes, plus the local test harnesses in local test mode. */
export function factoryHarnessesFor(options: { localMode: boolean }): readonly FactoryHarness[] {
  if (!options.localMode) return SUPPORTED_FACTORY_HARNESSES;
  return FACTORY_HARNESSES.filter((harness) => SUPPORTED_FACTORY_HARNESSES.includes(harness) || LOCAL_TEST_HARNESSES.includes(harness));
}

/** True only when a live spike recorded a pass for the harness. */
export function isFactoryHarnessVerified(harness: string, supported: readonly FactoryHarness[] = SUPPORTED_FACTORY_HARNESSES): boolean {
  return (supported as readonly string[]).includes(harness);
}

export function isFactoryHarnessSupported(
  harness: string,
  supported: readonly FactoryHarness[] = SUPPORTED_FACTORY_HARNESSES,
): harness is FactoryHarness {
  return (supported as readonly string[]).includes(harness);
}
