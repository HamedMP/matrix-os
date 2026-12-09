import { useState } from "react";
import { ArrowRight, Check, Download, ShieldCheck } from "lucide-react";
import type { AcademyClient } from "@matrix-os/client";
import { HISTORY_GOALS, type HistoryGoal, type HistorySource, type HistoryUpload } from "@matrix-os/contracts/academy";
import { MATRIX_RABBIT_LOOK } from "@matrix-os/contracts/rabbits";
import { Button } from "../Button.js";
import { RabbitAvatar } from "../rabbits/RabbitAvatar.js";
import { Pill } from "../studio/primitives/Pill.js";
import { SectionError, SectionLoading } from "../studio-section/SectionStates.js";
import { useSectionResource } from "../studio-section/use-section-resource.js";
import { shortDate } from "./format.js";
import { Bar } from "./parts.js";

const GOAL_LABEL: Record<HistoryGoal, string> = {
  engineer: "Engineer", product_manager: "Product manager", data_scientist: "Data scientist", commercial: "Commercial", curious: "Just curious",
};
const UPLOAD_LABEL: Record<HistoryUpload["state"], string> = { idle: "Not started", uploading: "Uploading", analyzing: "Analyzing", ready: "Ready", failed: "Failed" };

function size(bytes: number): string {
  if (bytes >= 1_000_000_000) return `${(bytes / 1_000_000_000).toFixed(1)} GB`;
  return `${Math.max(1, Math.round(bytes / 1_000_000))} MB`;
}

function sourceLine(source: HistorySource): string {
  const since = source.since ? ` · since ${shortDate(source.since).split(" ")[0]} ${new Date(source.since).getUTCFullYear()}` : "";
  return `${source.sessions} sessions${since} · ${size(source.bytes)}`;
}

function Consent({ sources, initial, onTakePlacement, client }: { sources: HistorySource[]; initial: HistoryUpload; onTakePlacement: () => void; client: AcademyClient }) {
  const computerName = initial.computerName;
  const [selected, setSelected] = useState<string[]>(() => sources.filter((source) => source.selected).map((source) => source.id));
  const [goal, setGoal] = useState<HistoryGoal>("engineer");
  const [upload, setUpload] = useState<HistoryUpload>(initial);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const selectedIds = new Set(selected);
  const toggle = (id: string) => setSelected((current) => (current.includes(id) ? current.filter((entry) => entry !== id) : [...current, id]));
  const start = () => {
    setBusy(true);
    setError(null);
    client.history.upload({ sources: selected, goal }).then(setUpload, (cause: unknown) => {
      console.warn("[academy] history upload failed", cause instanceof Error ? cause.name : "UnknownError");
      setError("Couldn't start the upload. Nothing was sent.");
    }).finally(() => setBusy(false));
  };
  return (
    <div className="ac-first" data-testid="academy-first-run">
      <section className="sx-card ac-col" style={{ padding: "var(--studio-space-8)", gap: "var(--studio-space-3)" }} aria-label="Build your skill profile">
        <RabbitAvatar look={MATRIX_RABBIT_LOOK} size={56} surface="light" />
        <h2 className="ac-display">Build your skill profile</h2>
        <span className="sx-meta">Upload agent history to personalize your lessons.</span>
        <span className="sx-stat-label">1 · Local history</span>
        <div className="sx-card" style={{ padding: 0, gap: 0 }}>
          {sources.length === 0 ? <span className="ac-check-row sx-meta">No agent history found on this device.</span> : null}
          {sources.map((source) => (
            <label key={source.id} className="ac-check-row">
              <input type="checkbox" checked={selectedIds.has(source.id)} onChange={() => toggle(source.id)} />
              <span className="ac-col"><span>{source.label}</span><span className="sx-meta">{sourceLine(source)}</span></span>
            </label>
          ))}
        </div>
        <span className="sx-stat-label">2 · Your goal</span>
        <div className="ac-row ac-wrap" role="group" aria-label="Your goal">
          {HISTORY_GOALS.map((entry) => (
            <button key={entry} type="button" className="ac-chip" style={{ background: "none", padding: 0 }} aria-pressed={goal === entry} onClick={() => setGoal(entry)}>
              <Pill>{GOAL_LABEL[entry]}</Pill>
            </button>
          ))}
        </div>
        {error ? <p role="alert" className="sx-meta ac-bad" style={{ margin: 0 }}>{error}</p> : null}
        <div className="sx-row-actions">
          <Button tone="studio" size="md" disabled={busy || selected.length === 0} onClick={start}><Download aria-hidden />Upload history</Button>
          <Button tone="studio" variant="ghost" size="md" onClick={onTakePlacement}><ArrowRight aria-hidden />Take placement</Button>
        </div>
        <span className="sx-meta ac-faint">CLI: matrix history upload</span>
      </section>
      <div className="ac-col" style={{ gap: "var(--studio-space-3)" }}>
        <div className="sx-card">
          <span className="sx-card-title">What happens</span>
          {[`Encrypted upload to ~/history on ${computerName}.`, "Analyzed locally; secrets stripped first.", "Delete anytime in Settings › Academy."].map((line) => (
            <span key={line} className="ac-row sx-meta"><Check aria-hidden size={14} className="ac-ok" />{line}</span>
          ))}
        </div>
        <div className="sx-card">
          <span className="sx-card-title">What never happens</span>
          {["Never sent to Matrix or used for training.", "Org sees 5+ team aggregates only.", "Nothing uploads until you confirm."].map((line) => (
            <span key={line} className="ac-row sx-meta"><ShieldCheck aria-hidden size={14} style={{ color: "var(--studio-status-info)" }} />{line}</span>
          ))}
        </div>
        {upload.state !== "idle" ? (
          <div className="ac-callout" data-testid="upload-progress">
            <span className="ac-strong">Upload progress</span>
            <div className="ac-row"><Bar pct={upload.pct} label="Upload progress" /><span className="sx-meta">{UPLOAD_LABEL[upload.state]} · {upload.pct}%</span></div>
            {upload.etaMinutes !== null ? <span className="sx-meta">~{upload.etaMinutes} min. Your tutor tells you when it&apos;s ready.</span> : null}
          </div>
        ) : null}
      </div>
    </div>
  );
}

/** First run (Figma 86.5): pick local history and a goal, then upload to your Matrix computer. */
export function FirstRunView({ client, onTakePlacement }: { client: AcademyClient; onTakePlacement: () => void }) {
  const sources = useSectionResource((signal) => client.history.sources({ signal }), "academy-history-sources");
  const status = useSectionResource((signal) => client.history.status({ signal }), "academy-history-status");
  if (!sources.data || !status.data) {
    if (sources.status === "error" || status.status === "error") return <SectionError title="History unavailable" onRetry={() => { sources.reload(); status.reload(); }} />;
    return <SectionLoading slow={sources.slow || status.slow} label="Looking for agent history" />;
  }
  return <Consent sources={sources.data} initial={status.data} client={client} onTakePlacement={onTakePlacement} />;
}
