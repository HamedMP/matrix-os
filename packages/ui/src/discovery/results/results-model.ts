import type { Finding, InterviewResults } from "@matrix-os/contracts/discovery";

/** Share of topic answers that were full, or null when there is nothing to measure (no topics or no shared interviews). */
export function fullCoverageRatio(results: InterviewResults): number | null {
  const total = results.coverage.length * results.shared;
  if (results.coverage.length === 0 || results.shared === 0) return null;
  return results.coverage.reduce((sum, row) => sum + row.full, 0) / total;
}

export function topicRatio(row: InterviewResults["coverage"][number], shared: number): number | null {
  return shared === 0 ? null : row.full / shared;
}

export function percent(value: number | null): string {
  return value === null ? "—" : `${Math.round(value * 100)}%`;
}

/** Distinct attribution labels on a finding's evidence, in order, for the chips. */
export function evidenceLabels(finding: Finding, max = 3): string[] {
  return [...new Set(finding.evidence.map((e) => e.attribution))].slice(0, max);
}

export const ANALYSIS_COPY: Record<InterviewResults["analysis"]["status"], string | null> = {
  idle: null,
  queued: "Ledger is about to analyse the newest interviews.",
  running: "Ledger is analysing the newest interviews.",
  waiting_for_analyst: "Ledger has not analysed these interviews yet. Findings appear once the analyst rabbit is connected. Topic coverage below comes from the answers.",
  needs_credit: "Add AI credit to keep the analysis going.",
  failed: "The last analysis failed. Earlier results are kept.",
};
