import type { DetectorLoop } from "./detector.js";
import type { TriageQueue } from "./queue.js";
import type { GuardianSignal, SignalBuffer, SignalSink } from "./signals.js";

// Where every ingested signal goes. All signals are buffered as case context.
// An `info` signal (e.g. a healthy `journey.phase` transition) only asks the
// stall detector to re-check that user; it never becomes a triage item (C1).

export interface SignalRouterDeps {
  buffer: Pick<SignalBuffer, "add">;
  triage: Pick<TriageQueue, "enqueue">;
  /** The detector once it exists; main creates it after the router. */
  detector: () => Pick<DetectorLoop, "onSignal"> | undefined;
}

export function createSignalRouter(deps: SignalRouterDeps): SignalSink {
  return (signal: GuardianSignal) => {
    deps.buffer.add(signal);
    if (signal.severity !== "info") deps.triage.enqueue(signal);
    deps.detector()?.onSignal(signal);
  };
}
