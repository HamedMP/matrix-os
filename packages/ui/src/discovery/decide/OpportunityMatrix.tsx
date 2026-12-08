import { ideaScore, isQuickWin, sourceCount, type Idea } from "@matrix-os/contracts/discovery";

const W = 420;
const H = 260;
const PAD = 36;

/** R25 impact × effort scatter: quick wins (high impact, low effort) sit top-left; dot size is the number of sources. */
export function OpportunityMatrix({ ideas, selectedId, onSelect }: { ideas: readonly Idea[]; selectedId: string | null; onSelect: (idea: Idea) => void }) {
  const x = (effort: number) => PAD + ((effort - 1) / 2) * (W - 2 * PAD);
  const y = (impact: number) => H - PAD - ((impact - 1) / 2) * (H - 2 * PAD);
  const seen = new Map<string, number>();
  return (
    <svg className="mdisc-matrix" viewBox={`0 0 ${W} ${H}`} role="group" aria-label="Opportunities by impact and effort">
      <rect x={PAD - 18} y={PAD - 18} width={(W - 2 * PAD) / 2 + 18} height={(H - 2 * PAD) / 2 + 18} className="mdisc-matrix-quick" rx={8} />
      <text x={PAD - 14} y={PAD - 24} className="mdisc-matrix-label">Quick wins</text>
      <text x={W / 2} y={H - 6} textAnchor="middle" className="mdisc-matrix-label">Effort →</text>
      <text x={10} y={H / 2} transform={`rotate(-90 10 ${H / 2})`} textAnchor="middle" className="mdisc-matrix-label">Impact →</text>
      {ideas.map((idea) => {
        const cell = `${idea.input.impact}:${idea.input.effort}`;
        const n = seen.get(cell) ?? 0;
        seen.set(cell, n + 1);
        const r = 6 + Math.min(sourceCount(idea.sources), 12);
        const cx = x(idea.input.effort) + (n % 4) * 14 - 21;
        const cy = y(idea.input.impact) + Math.floor(n / 4) * 14;
        return (
          <circle key={idea.id} cx={cx} cy={cy} r={r} role="button" tabIndex={0}
            aria-label={`${idea.input.title}: score ${ideaScore(idea.input, idea.sources).toFixed(1)}${isQuickWin(idea.input) ? ", quick win" : ""}`}
            className={`mdisc-dot${idea.id === selectedId ? " mdisc-dot-selected" : ""}${isQuickWin(idea.input) ? " mdisc-dot-quick" : ""}`}
            onClick={() => onSelect(idea)} onKeyDown={(e) => { if (e.key === "Enter" || e.key === " ") { e.preventDefault(); onSelect(idea); } }} />
        );
      })}
    </svg>
  );
}
