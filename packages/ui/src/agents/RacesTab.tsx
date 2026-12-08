import { useEffect, useState, type CSSProperties } from "react";
import type { Race, RaceEntry } from "@matrix-os/contracts/agents-orchestration";
import type { AgentsClient } from "./agents-client.js";
import { RaceView } from "./RaceView.js";
import { MergeHunksPanel } from "./MergeHunksPanel.js";
import { PickWinnerDialog } from "./PickWinnerDialog.js";

const muted: CSSProperties = { color: "var(--text-tertiary, var(--muted-foreground))" };
/** Diff stats move without stream events; refresh a running race this often. */
const RUNNING_REFRESH_MS = 10_000;

/**
 * Races on this computer, newest first. `version` changes with every stream event,
 * so a race.* event refetches at once; running races also refresh their diff stats.
 */
export function RacesTab({ client, version, onOpenEntry, onNewRace }: {
  client: AgentsClient;
  version: number;
  onOpenEntry(entry: RaceEntry): void;
  onNewRace(): void;
}) {
  const [races, setRaces] = useState<Race[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [tick, setTick] = useState(0);
  const anyRunning = races?.some((race) => race.state === "running") ?? false;
  const [picking, setPicking] = useState<Race | null>(null);
  const [merging, setMerging] = useState<Race | null>(null);
  const [notice, setNotice] = useState<{ text: string; undo?: () => void } | null>(null);
  const [rerun, setRerun] = useState<string | null>(null);

  useEffect(() => {
    let live = true;
    (async () => {
      try {
        const list = await client.races.list();
        // The newest race also refreshes its metrics (git diff stats) through get.
        const first = list[0];
        const fresh = first && first.state === "running" ? [await client.races.get(first.id), ...list.slice(1)] : list;
        if (live) { setRaces(fresh); setError(null); }
      } catch (failure: unknown) {
        console.warn("[agents] races unavailable:", failure instanceof Error ? failure.name : "unknown_error");
        if (live) setError("Races unavailable · Retry");
      }
    })();
    return () => { live = false; };
  }, [client, version, tick]);

  useEffect(() => {
    if (!anyRunning) return;
    const timer = setInterval(() => setTick((value) => value + 1), RUNNING_REFRESH_MS);
    return () => clearInterval(timer);
  }, [anyRunning]);

  async function benchmark(race: Race) {
    try {
      const saved = await client.races.saveBenchmark(race.id);
      setNotice({ text: "Saved as a benchmark" });
      setRerun(saved.id);
    } catch (failure: unknown) {
      console.warn("[agents] benchmark save failed:", failure instanceof Error ? failure.name : "unknown_error");
      setNotice({ text: "Could not save the benchmark" });
    }
  }
  async function runBenchmark(benchmarkId: string) {
    try {
      await client.races.rerunBenchmark(benchmarkId);
      setRerun(null);
      setTick((value) => value + 1);
    } catch (failure: unknown) {
      console.warn("[agents] benchmark rerun failed:", failure instanceof Error ? failure.name : "unknown_error");
      setNotice({ text: "Could not rerun · Retry" });
    }
  }

  async function unpick(picked: Race) {
    try {
      await client.races.unpick(picked.id, picked.revision);
      setTick((value) => value + 1);
    } catch (failure: unknown) {
      console.warn("[agents] unpick failed:", failure instanceof Error ? failure.name : "unknown_error");
      setNotice({ text: "Too late to undo" });
    }
  }

  async function cancel(race: Race) {
    try {
      await client.races.cancel(race.id, race.revision);
      setTick((value) => value + 1);
    } catch (failure: unknown) {
      console.warn("[agents] race cancel failed:", failure instanceof Error ? failure.name : "unknown_error");
      setError("Could not cancel · Retry");
    }
  }

  if (error) return <p role="alert" className="p-6 text-xs">{error} <button type="button" className="underline" onClick={() => setTick((value) => value + 1)}>Retry</button></p>;
  if (races === null) return <p className="p-6 text-xs" style={muted}>Loading races…</p>;
  if (races.length === 0) {
    return <div role="status" className="flex flex-col items-center gap-2 p-10 text-center text-xs" data-testid="races-empty">
      <p className="text-sm font-medium">No races yet</p>
      <p style={muted}>Run one task on two to four agents side by side and keep the best.</p>
      <button type="button" className="rounded-md border px-2.5 py-1" onClick={onNewRace}>Run on several agents</button>
    </div>;
  }
  return <div className="flex flex-col gap-4 p-4">
    {notice ? <p role="status" className="text-xs" style={muted}>{notice.text}{notice.undo ? <> · <button type="button" className="underline" onClick={notice.undo}>Undo</button></> : null}
      {rerun ? <> · <button type="button" className="underline" onClick={() => { void runBenchmark(rerun); }}>Rerun now</button></> : null}</p> : null}
    {races.map((race) => <RaceView key={race.id} race={race} onOpenEntry={onOpenEntry}
      onCancel={() => { void cancel(race); }} onPick={() => setPicking(race)} onBenchmark={() => { void benchmark(race); }} onMerge={() => setMerging(race)} />)}
    {merging && client ? <MergeHunksPanel client={client} race={merging} onClose={() => setMerging(null)} onMerged={() => setTick((value) => value + 1)} /> : null}
    {picking ? <PickWinnerDialog open onClose={() => setPicking(null)} client={client} race={picking} onPicked={(picked) => {
      setTick((value) => value + 1);
      const timer = setTimeout(() => setNotice(null), 5_000);
      setNotice({ text: "Kept one branch · the others go in 5 s", undo: () => {
        clearTimeout(timer);
        setNotice(null);
        void unpick(picked);
      } });
    }} /> : null}
  </div>;
}
