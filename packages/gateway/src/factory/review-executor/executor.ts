/**
 * The review executor (spec 2730 "Runner" 5, "Review executor"): spec 069's
 * `review-loop.ts` is a state machine with no driver; this drives one review
 * round on it. It records the round, runs a reviewer (any runner of an agent
 * in a worktree: the factory stage tab, or spec 069's own sessions), parses
 * `.matrix/review-round-N.md` with `findings-parser.ts`, and returns the
 * findings. After the last round the caller posts one PR summary comment
 * built by `reviewSummaryComment`.
 *
 * The executor is stateless across computers: the round number comes from the
 * caller, and the state machine record is rebuilt for that round, so rounds
 * may run on different reviewer computers.
 */
import { lstat } from "node:fs/promises";
import { join } from "node:path";
import { FACTORY_LIMITS, utf8Bytes, type FactoryErrorCode, type FindingsResult } from "@matrix-os/contracts/factory";
import type { SupportedAgent } from "../../agent-launcher.js";
import { parseFindingsFile, type FindingsParseSuccess, type ParsedFinding } from "../../findings-parser.js";
import {
  completeReview, createReviewLoopRecord, startNextReviewRound, type ReviewLoopRecord,
} from "../../review-loop.js";

export function reviewRoundPath(round: number): string {
  return `.matrix/review-round-${Math.trunc(round)}.md`;
}

export interface ReviewRoundInput {
  id: string;
  projectSlug: string;
  worktreeId: string;
  pr: number;
  round: number;
  maxRounds: number;
  reviewer: SupportedAgent;
  implementer: SupportedAgent;
  worktreePath: string;
  sessionId: string;
  /** Run the reviewer agent until it reports done (or fails). */
  runReviewer(): Promise<{ ok: true; summary: string } | { ok: false; code: FactoryErrorCode; retryable: boolean }>;
  now?: () => string;
}

export type ReviewRoundOutcome =
  | { ok: true; record: ReviewLoopRecord; parse: FindingsParseSuccess; result: FindingsResult; last: boolean }
  | { ok: false; record: ReviewLoopRecord; code: FactoryErrorCode; retryable: boolean };

/** A record positioned just before `round`, as if earlier rounds ran here. */
function recordBefore(input: ReviewRoundInput): ReviewLoopRecord {
  const record = createReviewLoopRecord({
    id: input.id, projectSlug: input.projectSlug, worktreeId: input.worktreeId, pr: input.pr,
    reviewer: input.reviewer, implementer: input.implementer, maxRounds: input.maxRounds,
    convergenceGate: "findings_only", verificationCommands: [], ...(input.now ? { now: input.now } : {}),
  });
  return input.round <= 1 ? record : { ...record, status: "implementing", round: input.round - 1 };
}

const SEVERITY: Record<ParsedFinding["severity"], FindingsResult["findings"][number]["severity"]> = {
  high: "blocking", medium: "important", low: "nit",
};
const RANK: Record<ParsedFinding["severity"], number> = { high: 0, medium: 1, low: 2 };

/** Findings as the stage result, blocking first, trimmed (lowest priority first) to stay under the 32 KiB result limit. */
export function findingsResult(round: number, summary: string, findings: readonly ParsedFinding[]): FindingsResult {
  const mapped = [...findings].sort((a, b) => RANK[a.severity] - RANK[b.severity]).slice(0, 100).map((finding) => ({
    severity: SEVERITY[finding.severity],
    title: finding.summary.slice(0, 200),
    file: finding.file.slice(0, 300),
    line: finding.line,
    body: (finding.details ?? "").slice(0, 4000),
  }));
  const result: FindingsResult = { summary: summary.slice(0, 4000), round, findings: mapped };
  let budget = 1500;
  while (utf8Bytes(JSON.stringify(result)) > FACTORY_LIMITS.resultBytes - 512 && budget > 0) {
    for (const finding of result.findings) finding.body = finding.body.slice(0, budget);
    budget = budget >= 300 ? Math.floor(budget / 2) : 0;
  }
  // Long paths and titles alone can pass the limit: drop the lowest-priority findings (the end) until it fits.
  while (utf8Bytes(JSON.stringify(result)) > FACTORY_LIMITS.resultBytes - 512 && result.findings.length > 0) result.findings.pop();
  return result;
}

export async function runReviewRound(input: ReviewRoundInput): Promise<ReviewRoundOutcome> {
  const started = startNextReviewRound(recordBefore(input), { sessionId: input.sessionId, ...(input.now ? { now: input.now } : {}) });
  if (!started.ok) return { ok: false, record: recordBefore(input), code: "internal_error", retryable: false };
  const record = started.review;
  const reviewer = await input.runReviewer();
  if (!reviewer.ok) return { ok: false, record, code: reviewer.code, retryable: reviewer.retryable };

  const relative = reviewRoundPath(input.round);
  const absolute = join(input.worktreePath, relative);
  const info = await lstat(absolute).catch((error: unknown) => {
    if ((error as { code?: unknown }).code === "ENOENT") return null;
    throw error;
  });
  if (!info || !info.isFile() || info.isSymbolicLink() || info.size > 256 * 1024) {
    return { ok: false, record, code: "invalid_output", retryable: false };
  }
  const parse = await parseFindingsFile(absolute);
  const completed = completeReview(record, { parseResult: parse, findingsPath: relative, ...(input.now ? { now: input.now } : {}) });
  if (!completed.ok || !parse.ok) return { ok: false, record: completed.ok ? completed.review : record, code: "invalid_output", retryable: false };
  const last = completed.review.status !== "implementing";
  return { ok: true, record: completed.review, parse, result: findingsResult(input.round, reviewer.summary, parse.findings), last };
}

/** One PR comment after the last round: the verdict and the open findings. */
export function reviewSummaryComment(input: { round: number; maxRounds: number; result: FindingsResult; runUrl?: string }): string {
  const counts = { blocking: 0, important: 0, nit: 0 };
  for (const finding of input.result.findings) counts[finding.severity] += 1;
  const lines = [
    `### Factory review: round ${input.round} of ${input.maxRounds}`,
    "",
    input.result.findings.length === 0
      ? "No open findings."
      : `${input.result.findings.length} open finding(s): ${counts.blocking} blocking, ${counts.important} important, ${counts.nit} nit.`,
    "",
  ];
  for (const finding of input.result.findings.slice(0, 30)) {
    lines.push(`- **${finding.severity}** \`${(finding.file ?? "").replace(/`/g, "")}${finding.line ? `:${finding.line}` : ""}\` ${finding.title.replace(/[\r\n]+/g, " ")}`);
  }
  if (input.runUrl) lines.push("", `Run: ${input.runUrl}`);
  return lines.join("\n");
}
