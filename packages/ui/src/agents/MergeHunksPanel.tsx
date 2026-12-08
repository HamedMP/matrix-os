import { useEffect, useMemo, useState, type CSSProperties } from "react";
import type { MergeRaceResult, Race, RaceDiff, RaceDiffHunk } from "@matrix-os/contracts/agents-orchestration";
import type { AgentsClient } from "./agents-client.js";
import { conflictKeys, hunkLabel, hunkLineStyle, pickKey, racerLabels } from "./merge-model.js";
import { muted, border } from "./agent-styles.js";

const LINE: Record<"add" | "del" | "ctx", CSSProperties> = {
  add: { background: "var(--studio-diff-add-bg, rgba(22, 163, 74, 0.10))" }, del: { background: "var(--studio-diff-del-bg, rgba(220, 38, 38, 0.10))" }, ctx: {},
};

function HunkRow({ label, path, hunk, checked, conflict, onToggle }: {
  label: string; path: string; hunk: RaceDiffHunk; checked: boolean; conflict: boolean; onToggle(): void;
}) {
  return <li className="flex flex-col gap-1 rounded-md border p-1.5" style={conflict ? { borderColor: "var(--studio-tint-text-failed, #DC2626)" } : border} data-testid={conflict ? "hunk-conflict" : undefined}>
    <label className="flex items-center gap-2">
      <input type="checkbox" aria-label={`${label} · ${path}:${hunk.oldStart}`} checked={checked} onChange={onToggle} />
      <span className="font-medium">{label}</span>
      <span style={muted}>line {hunk.oldStart} · {hunkLabel(hunk)}</span>
    </label>
    <pre className="overflow-x-auto font-mono text-[11px] leading-4">{hunk.lines.map((line, index) =>
      // Lines repeat inside a hunk; the position is the identity here.
      // eslint-disable-next-line react/no-array-index-key
      <div key={index} style={LINE[hunkLineStyle(line)]}>{line}</div>)}{hunk.truncated ? <div style={muted}>…</div> : null}</pre>
  </li>;
}

function Outcome({ result }: { result: MergeRaceResult }) {
  if (result.state === "merged") return <p role="status" className="font-medium" style={{ color: "var(--studio-tint-text-done, #15803D)" }}>Merged into {result.branch}</p>;
  return <p role="alert" style={{ color: "var(--studio-tint-text-failed, #B91C1C)" }}>These picks overlap in {result.conflicts.map((c) => c.path).join(", ")}. Keep one of each red pair and merge again.</p>;
}

/**
 * 5.3d Merge the best parts (RAC-5, RAC-7): each file's hunks per racer; the person picks
 * hunks and merges them into race/<id>/merged. Overlapping picks are shown, never merged.
 */
export function MergeHunksPanel({ client, race, onClose, onMerged }: {
  client: AgentsClient; race: Race; onClose(): void; onMerged(branch: string): void;
}) {
  const [diff, setDiff] = useState<RaceDiff | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [picked, setPicked] = useState<Array<{ entryId: string; hunkId: string }>>([]);
  const [result, setResult] = useState<MergeRaceResult | null>(null);
  const [merging, setMerging] = useState(false);
  const labels = useMemo(() => racerLabels(race), [race]);
  const pickedKeys = useMemo(() => new Set(picked.map((p) => pickKey(p.entryId, p.hunkId))), [picked]);
  const conflicts = useMemo(() => conflictKeys(result), [result]);

  useEffect(() => {
    let live = true;
    client.races.diff(race.id).then((value) => { if (live) setDiff(value); }, (failure: unknown) => {
      console.warn("[agents] race diff unavailable:", failure instanceof Error ? failure.name : "unknown_error");
      if (live) setError("The racers' changes are unavailable right now");
    });
    return () => { live = false; };
  }, [client, race.id]);

  function toggle(entryId: string, hunkId: string) {
    setPicked((current) => (current.some((p) => p.entryId === entryId && p.hunkId === hunkId)
      ? current.filter((p) => !(p.entryId === entryId && p.hunkId === hunkId))
      : [...current, { entryId, hunkId }]));
  }

  async function merge() {
    setMerging(true);
    try {
      const next = await client.races.merge(race.id, { hunks: picked });
      setResult(next);
      setError(null);
      if (next.state === "merged") onMerged(next.branch);
    } catch (failure: unknown) {
      console.warn("[agents] race merge failed:", failure instanceof Error ? failure.name : "unknown_error");
      setError("The merge did not go through · the racers may have changed, reload and pick again");
    } finally {
      setMerging(false);
    }
  }

  return <section aria-label="Merge the best parts" className="flex flex-col gap-2 rounded-xl border p-3 text-xs" style={border}>
    <div className="flex items-center gap-2">
      <p className="flex-1 font-medium">Merge the best parts</p>
      <button type="button" disabled={merging || picked.length === 0 || result?.state === "merged"} onClick={() => { void merge(); }}
        className="rounded-md px-2.5 py-1 font-medium disabled:opacity-50" style={{ background: "var(--studio-action-primary, var(--text-primary, var(--foreground)))", color: "var(--studio-action-primary-fg, var(--bg-surface, var(--background)))" }}>Merge selected</button>
      <button type="button" className="underline" style={muted} onClick={onClose}>Close</button>
    </div>
    {result ? <Outcome result={result} /> : null}
    {error ? <p role="alert">{error}</p> : null}
    {diff?.unavailableEntryIds.map((id) => <p key={id} style={muted}>{labels.get(id) ?? "Racer"}: changes unavailable</p>)}
    {diff && diff.files.length === 0 && diff.unavailableEntryIds.length === 0 ? <p style={muted}>No racer changed any file yet.</p> : null}
    {diff?.files.map((file) => <div key={file.path} className="flex flex-col gap-1">
      <p className="font-mono text-[11px] font-medium">{file.path}</p>
      <ul className="flex flex-col gap-1">{file.entries.flatMap((entry) => entry.hunks.map((hunk) =>
        <HunkRow key={pickKey(entry.entryId, hunk.id)} label={labels.get(entry.entryId) ?? "Racer"} path={file.path} hunk={hunk}
          checked={pickedKeys.has(pickKey(entry.entryId, hunk.id))} conflict={conflicts.has(pickKey(entry.entryId, hunk.id))}
          onToggle={() => toggle(entry.entryId, hunk.id)} />))}</ul>
    </div>)}
  </section>;
}
