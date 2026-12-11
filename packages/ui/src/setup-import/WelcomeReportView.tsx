import { Sparkles } from "lucide-react";
import type { WelcomeReport } from "@matrix-os/contracts/setup-import";
import { Button } from "../Button.js";
import { Pill } from "../studio/primitives/Pill.js";
import { EmptyState } from "../studio/shell/EmptyState.js";
import { InfoTip, SectionLoading } from "../studio-section/SectionStates.js";
import { FINDING_TAG, formatMoney, harnessLine, harnessRows } from "./setup-import-model.js";

export type ReadyReport = Extract<WelcomeReport, { status: "ready" }>;

export interface WelcomeReportActions {
  onOpenStudio?: () => void;
  onFixKeys?: () => void;
  onAcademy?: () => void;
  onUndo: () => void;
}

function Stat({ value, label, detail }: { value: string; label: string; detail: string }) {
  return (
    <div className="cx-card">
      <p className="cx-stat-value">{value}</p>
      <div><p className="cx-card-title">{label}</p><p className="cx-meta">{detail}</p></div>
    </div>
  );
}

/** Figma 87.8 / 87.12: sessions, time, API value, what came over, by-tool bars and three insights. */
export function WelcomeReportBody({ report, actions }: { report: ReadyReport; actions: WelcomeReportActions }) {
  const { imported } = report;
  const rows = harnessRows(report);
  return (
    <div className="cx-stack" data-testid="welcome-report">
      <div className="cx-grid-4 setup-import-stats">
        <Stat value={report.sessions.toLocaleString("en-US")} label="Sessions imported" detail={harnessLine(report)} />
        <Stat value={report.activeHours === null ? "—" : `${Math.round(report.activeHours)} h`} label="Active time" detail={[report.peakDays ? `Peak ${report.peakDays}` : null, report.parallelism ? `${report.parallelism}× parallel` : null].filter(Boolean).join(" · ") || "Across all tools"} />
        <Stat value={report.estimatedApiValueMinor === null ? "—" : formatMoney(report.estimatedApiValueMinor)} label="Est. API value"
          detail={`${report.cacheHitPct === null ? "" : `${report.cacheHitPct}% cache hit · `}list prices`} />
        <Stat value={String(imported.skills)} label="Skills & live panes" detail={`${imported.projects} projects · ${imported.livePanes} live · ${imported.keysNeeded} keys needed`} />
      </div>
      <div className="cx-grid-2 setup-import-report-columns">
        <section className="cx-card" aria-label="Sessions by tool">
          <h2 className="cx-card-title">Sessions by tool</h2>
          {rows.map((row, index) => (
            <div key={row.label} className="cx-stack cx-stack-xs">
              <span><span className="cx-card-title">{row.label}</span> <span className="cx-meta">{row.sessions.toLocaleString("en-US")} · {row.pct}%</span></span>
              <div className="cx-bar" data-rank={index}><span style={{ width: `${row.pct}%` }} /></div>
            </div>
          ))}
          {report.topSkills.length > 0 ? <p className="cx-meta">Top skills: {report.topSkills.map((skill) => `${skill.name} (${skill.uses})`).join(" · ")}</p> : null}
        </section>
        <section className="cx-card" aria-label="AI Insights">
          <div className="cx-card-head">
            <h2 className="cx-card-title">AI Insights</h2>
            {report.academySeeded ? <Pill tone="done">Academy ready</Pill> : null}
            <InfoTip label="Computed on your Main computer from your imported history. Nothing is sent anywhere. Values use API list prices." />
          </div>
          {report.findings.map((finding) => (
            <div key={finding.title} className="cx-finding">
              <div className="cx-card-head"><Pill tone={FINDING_TAG[finding.tag].tone}>{FINDING_TAG[finding.tag].label}</Pill><span className="cx-card-title">{finding.title}</span></div>
              <span className="cx-meta">{finding.detail}</span>
            </div>
          ))}
        </section>
      </div>
      <div className="cx-actions">
        <Button tone="studio" size="sm" disabled={!actions.onOpenStudio} onClick={actions.onOpenStudio}>Open Studio</Button>
        {imported.keysNeeded > 0 ? <Button tone="studio" variant="secondary" size="sm" disabled={!actions.onFixKeys} onClick={actions.onFixKeys}>Fix keys</Button> : null}
        {report.academySeeded ? <Button tone="studio" variant="secondary" size="sm" disabled={!actions.onAcademy} onClick={actions.onAcademy}>Academy</Button> : null}
        <Button tone="studio" variant="secondary" size="sm" onClick={actions.onUndo}>Undo</Button>
      </div>
    </div>
  );
}

/** Pending or unavailable insights: the import still counts ("Retry insights"). */
export function WelcomeReportFallback({ report, slow, onRetry, onUndo }: { report: WelcomeReport | null; slow: boolean; onRetry: () => void; onUndo: () => void }) {
  if (!report) return <SectionLoading slow={slow} label="Loading Welcome Report" />;
  return (
    <EmptyState icon={Sparkles} title="Your setup is imported" description={report.status === "pending" ? "Insights are still running." : report.status === "unavailable" && report.reason === "timed_out" ? "Insights couldn't finish yet." : "Insights need 10+ sessions."}
      actions={<><Button tone="studio" variant="secondary" size="sm" onClick={onRetry}>Retry insights</Button><Button tone="studio" variant="secondary" size="sm" onClick={onUndo}>Undo</Button></>} />
  );
}
