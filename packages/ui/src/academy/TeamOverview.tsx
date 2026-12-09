import { BarChart3, ChevronRight, GaugeCircle, GraduationCap, Mail, ShieldCheck, Users } from "lucide-react";
import type { TeamOverview } from "@matrix-os/contracts/academy";
import { Button } from "../Button.js";
import { Pill } from "../studio/primitives/Pill.js";
import { InfoTip } from "../studio-section/SectionStates.js";
import { Bar, IconTile, StatTile } from "./parts.js";

type Overview = Extract<TeamOverview, { status: "enabled" }>;

export const ACADEMY_TEAMS_URL = "https://matrix-os.com/academy/teams";

/** CSV of the aggregate rows only (hidden groups stay hidden). */
export function teamOverviewCsv(overview: Overview): string {
  const cell = (value: string | number | null) => {
    const text = value === null ? "" : String(value);
    // Neutralize spreadsheet formulas and quote every cell.
    return `"${(/^[=+\-@]/.test(text) ? `'${text}` : text).replaceAll("\"", "\"\"")}"`;
  };
  const rows = overview.rows.map((row) => [row.name, row.people, row.adoptionPct, row.activeWeekly, row.topGap?.label ?? null, row.topGap?.pct ?? null, row.track?.title ?? null]);
  return [["Team", "People", "Adoption %", "Active weekly", "Top gap", "Never tried %", "Recommended track"], ...rows].map((line) => line.map(cell).join(",")).join("\n");
}

/** Academy › Team overview (Figma 86.9): aggregates only; groups under 5 read "Hidden (<5 people)". */
export function TeamOverviewBody({ overview, onAssign }: { overview: Overview; onAssign: (preset: { trackId?: string; targetKey?: string }) => void }) {
  const { tiles } = overview;
  return (
    <section className="ac-col" style={{ gap: "var(--studio-space-4)" }} aria-label="Team overview" data-testid="academy-team">
      <div className="ac-quiet ac-row">
        <ShieldCheck aria-hidden size={14} style={{ color: "var(--studio-status-info)" }} />
        <span className="sx-meta ac-grow">Aggregate team view (5+ members).</span>
        <InfoTip label="No transcripts, prompts, paths or per-person cost. People see their own detail." />
      </div>
      <div className="ac-grid-4">
        <StatTile label="Adoption" value={tiles.adoption ? `${tiles.adoption.pct}%` : "—"} detail={tiles.adoption ? `${tiles.adoption.deltaPts >= 0 ? "+" : ""}${tiles.adoption.deltaPts} pts (30d)` : "Too few people"} />
        <StatTile label="Weekly active" value={tiles.weeklyActive ? `${tiles.weeklyActive.active} of ${tiles.weeklyActive.total}` : "—"} detail="1+ session/week" />
        <StatTile label="Tracks in progress" value={tiles.tracksInProgress ? String(tiles.tracksInProgress.total) : "—"} detail={tiles.tracksInProgress ? `${tiles.tracksInProgress.assigned} assigned · ${tiles.tracksInProgress.selfPicked} self-picked` : "Too few people"} />
        <StatTile label="Certificates" value={tiles.certificates ? String(tiles.certificates.total) : "—"} detail={tiles.certificates ? `${tiles.certificates.thisMonth} this month` : "Too few people"} />
      </div>
      {overview.roles.length > 0 ? (
        <>
          <h2 className="sx-section-title">Skill gaps by role</h2>
          <div className="ac-grid-4">
            {overview.roles.map((role) => (
              <div key={role.role} className="sx-card" data-testid="role-gap">
                <div className="ac-row"><span className="ac-strong ac-grow">{role.label}</span><span className="sx-meta">{role.people} people</span></div>
                {role.gap ? (
                  <>
                    <span>Gap: {role.gap.label}</span>
                    <div className="ac-row"><Bar pct={role.gap.neverTriedPct} tone="warn" label={`${role.label} never tried`} /><span className="sx-meta">{role.gap.neverTriedPct}% never tried</span></div>
                  </>
                ) : <span className="sx-meta">Too few people to show</span>}
                {role.track ? (
                  <div className="ac-row">
                    <GraduationCap aria-hidden size={14} style={{ color: "var(--studio-status-info)" }} />
                    <span className="ac-grow">{role.track.title}</span>
                    <Button tone="studio" variant="secondary" size="sm" aria-label={`Assign ${role.track.title} to ${role.label}`} onClick={() => onAssign({ trackId: role.track!.id, targetKey: `role:${role.role}` })}>Assign</Button>
                  </div>
                ) : null}
              </div>
            ))}
          </div>
        </>
      ) : null}
      <div className="ac-section-head">
        <h2 className="sx-section-title">By team</h2>
        <span className="ac-row sx-meta ac-faint">3+ active weeks / 4<InfoTip label="Adoption counts people active in 3 of the last 4 weeks." /></span>
      </div>
      <table className="sx-table ac-table">
        <thead><tr><th>Team</th><th>Adoption</th><th>Active weekly</th><th>Top gap</th><th>Recommended track</th><th aria-label="Open" /></tr></thead>
        <tbody>
          {overview.rows.map((row) => (
            <tr key={row.groupId}>
              <td><div className="ac-col"><span>{row.name}</span><span className="sx-meta">{row.people} people{row.roleLabel ? ` · ${row.roleLabel}` : ""}</span></div></td>
              {row.adoptionPct === null ? (
                <>
                  <td>—</td>
                  <td><div className="ac-col"><span>—</span><span className="sx-meta">active weekly</span></div></td>
                  <td>Hidden (&lt;5 people)</td>
                  <td><span className="ac-row"><GraduationCap aria-hidden size={14} />—</span></td>
                </>
              ) : (
                <>
                  <td><div className="ac-row" style={{ maxWidth: 220 }}><Bar pct={row.adoptionPct} tone="done" label={`${row.name} adoption`} /><span>{row.adoptionPct}%</span></div></td>
                  <td><div className="ac-col"><span>{row.activeWeekly} of {row.people}</span><span className="sx-meta">active weekly</span></div></td>
                  <td>{row.topGap ? <span className="ac-row"><Pill tone="info">Top gap</Pill>{row.topGap.label} · {row.topGap.pct}%</span> : "—"}</td>
                  <td><span className="ac-row"><GraduationCap aria-hidden size={14} />{row.track?.title ?? "—"}</span></td>
                </>
              )}
              <td><ChevronRight aria-hidden size={14} className="ac-faint" /></td>
            </tr>
          ))}
        </tbody>
      </table>
    </section>
  );
}

const FEATURES = [
  { icon: BarChart3, title: "Adoption & skill gaps", detail: "Team and role aggregates (5+ members)." },
  { icon: GraduationCap, title: "Role-based tracks", detail: "Assign by role with due dates." },
  { icon: GaugeCircle, title: "Progress & ROI", detail: "Completion tracking and group before/after." },
  { icon: Users, title: "Workshops & plans", detail: "Live cohorts and multi-week curricula." },
] as const;

/** Academy for teams is not enabled (Figma 86.12): what it adds and Contact us. */
export function TeamNotEnabled() {
  return (
    <section className="sx-card ac-col" style={{ maxWidth: 620, margin: "var(--studio-space-6) auto 0", padding: "var(--studio-space-8)", gap: "var(--studio-space-3)" }} aria-label="Academy for teams" data-testid="academy-team-off">
      <IconTile icon={Users} size="lg" />
      <h2 className="ac-display">Academy for teams</h2>
      <span className="sx-meta">Org analytics, assigned tracks, and live workshops.</span>
      {FEATURES.map(({ icon: Icon, title, detail }) => (
        <div key={title} className="ac-row" style={{ alignItems: "flex-start" }}>
          <Icon aria-hidden size={16} style={{ color: "var(--studio-status-info)" }} />
          <div className="ac-col"><span>{title}</span><span className="sx-meta">{detail}</span></div>
        </div>
      ))}
      <div className="ac-quiet ac-row">
        <div className="ac-col ac-grow"><span className="ac-strong">Academy for teams</span><span className="sx-meta">Pricing: Contact us</span></div>
        <a className="st-btn" data-variant="primary" data-size="sm" href={`${ACADEMY_TEAMS_URL}#contact`} target="_blank" rel="noopener noreferrer"><Mail aria-hidden size={12} />Contact us</a>
        <a className="st-btn" data-variant="ghost" data-size="sm" href={`${ACADEMY_TEAMS_URL}#sample-report`} target="_blank" rel="noopener noreferrer">Sample report</a>
      </div>
      <span className="sx-meta ac-faint">Visible to org admins only.</span>
    </section>
  );
}
