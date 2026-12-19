import { useEffect, useState } from "react";
import {
  CAPACITY_SUMMARY_URL,
  POLL_INTERVAL_MS,
  describeCapacity,
  formatGiB,
  parseCapacitySummary,
  type CapacitySummary,
} from "./capacity";

const SAFE_ERROR = "Capacity data is unavailable.";
const NOT_CONFIGURED_STATUS = 403;

type LoadState =
  | { kind: "loading" }
  | { kind: "ready"; summary: CapacitySummary; checkedAt: Date }
  | { kind: "setup" }
  | { kind: "error"; summary: CapacitySummary | null; checkedAt: Date | null };

async function loadSummary(): Promise<CapacitySummary | "setup" | null> {
  const bridge = window.MatrixOS;
  if (!bridge) return null;
  try {
    return parseCapacitySummary(await bridge.proxyFetch(CAPACITY_SUMMARY_URL));
  } catch (err: unknown) {
    // The gateway refuses the URL (403) until this computer holds the monitor token;
    // the app bridge rejects with that status, not the gateway's body.
    if (err instanceof Error && (err as Error & { status?: unknown }).status === NOT_CONFIGURED_STATUS) return "setup";
    console.warn("[free-capacity] summary request failed", err instanceof Error ? err.name : typeof err);
    return null;
  }
}

export default function App() {
  const [state, setState] = useState<LoadState>({ kind: "loading" });

  useEffect(() => {
    let active = true;
    const poll = async () => {
      const result = await loadSummary();
      if (!active) return;
      if (result === "setup") {
        setState({ kind: "setup" });
        return;
      }
      setState((previous) => result
        ? { kind: "ready", summary: result, checkedAt: new Date() }
        // Keep the last good numbers visible next to the error.
        : previous.kind === "ready" || previous.kind === "error"
          ? { kind: "error", summary: previous.summary, checkedAt: previous.checkedAt }
          : { kind: "error", summary: null, checkedAt: null });
    };
    void poll();
    const interval = setInterval(() => { void poll(); }, POLL_INTERVAL_MS);
    return () => {
      active = false;
      clearInterval(interval);
    };
  }, []);

  return (
    <main className="capacity">
      <header className="capacity-header">
        <h1>Free capacity</h1>
        <p>Free computers on Matrix metal hosts. Refreshes every minute.</p>
      </header>
      {state.kind === "loading" ? <p className="capacity-muted">Loading capacity...</p> : null}
      {state.kind === "setup" ? <SetupSteps /> : null}
      {state.kind === "error" ? <p className="capacity-error" role="alert">{SAFE_ERROR}</p> : null}
      {state.kind === "ready" || (state.kind === "error" && state.summary)
        ? <SummaryView summary={state.summary!} checkedAt={state.checkedAt} />
        : null}
    </main>
  );
}

function SetupSteps() {
  return (
    <section className="capacity-card" aria-labelledby="setup-title">
      <h2 id="setup-title">Connect this computer</h2>
      <p>
        Save the capacity monitor read token in <code>~/system/free-capacity-monitor.json</code> as{" "}
        <code>{"{\"token\": \"...\"}"}</code>, then reopen this app. The token reads counts only.
      </p>
    </section>
  );
}

function SummaryView({ summary, checkedAt }: { summary: CapacitySummary; checkedAt: Date | null }) {
  const view = describeCapacity(summary);
  return (
    <>
      {view.addHost ? (
        <section className="capacity-warning" role="status">
          <h2>Add a second host</h2>
          <p>
            Committed memory is {view.memoryPercent}% of the admission ceiling, past the {view.thresholdPercent}% line.
            Order and register another metal host before free signups fill this one.
          </p>
        </section>
      ) : null}
      <section className="capacity-card" aria-labelledby="memory-title">
        <h2 id="memory-title">Host memory</h2>
        <meter
          className="capacity-meter"
          aria-label="Committed host memory"
          min={0}
          max={100}
          value={view.memoryPercent}
        />
        <div className={`capacity-gauge capacity-gauge-${view.level}`} aria-hidden="true">
          <div className="capacity-gauge-fill" style={{ width: `${view.memoryPercent}%` }} />
          <div className="capacity-gauge-line" style={{ left: `${view.thresholdPercent}%` }} />
        </div>
        <p className="capacity-muted">
          {formatGiB(summary.committedMib)} committed of {formatGiB(summary.admissionCeilingMib)} admission ceiling
          ({view.memoryPercent}%; second host at {view.thresholdPercent}%)
        </p>
      </section>
      <section className="capacity-stats" aria-label="Counts">
        <Stat label="Free owners counted" value={`${summary.countedOwners} of ${summary.maxRuntimes}`} />
        <Stat label="Running" value={String(summary.running)} />
        <Stat label="Suspended" value={String(summary.suspended)} />
        <Stat label="Previews running" value={String(summary.previewsRunning)} />
      </section>
      <section className="capacity-card" aria-labelledby="hosts-title">
        <h2 id="hosts-title">Hosts</h2>
        {summary.hosts.length === 0 ? <p className="capacity-muted">No active host.</p> : (
          <table className="capacity-hosts">
            <thead>
              <tr><th scope="col">Host</th><th scope="col">Status</th><th scope="col">Committed</th><th scope="col">Ceiling</th><th scope="col">Memory</th></tr>
            </thead>
            <tbody>
              {summary.hosts.map((host) => (
                <tr key={host.name}>
                  <td>{host.name}</td>
                  <td>{host.status}</td>
                  <td>{formatGiB(host.committedMib)}</td>
                  <td>{formatGiB(host.admissionCeilingMib)}</td>
                  <td>{formatGiB(host.memoryCapacityMib)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </section>
      {checkedAt ? <p className="capacity-muted">Checked {checkedAt.toLocaleTimeString()}</p> : null}
    </>
  );
}

function Stat({ label, value }: { label: string; value: string }) {
  return (
    <div className="capacity-stat">
      <span className="capacity-stat-label">{label}</span>
      <span className="capacity-stat-value">{value}</span>
    </div>
  );
}
