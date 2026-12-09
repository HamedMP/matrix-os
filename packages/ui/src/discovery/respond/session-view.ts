import type { RespondentSession, TranscriptSegment } from "@matrix-os/contracts/discovery";

/** The interviewer's latest line, the one the person is answering. */
export function currentQuestion(session: RespondentSession): TranscriptSegment | null {
  for (let i = session.segments.length - 1; i >= 0; i--) if (session.segments[i]!.speaker === "interviewer") return session.segments[i]!;
  return null;
}

export function elapsedLabel(session: RespondentSession, now: number): string {
  if (!session.startedAt) return "00:00";
  const end = session.endedAt ? Date.parse(session.endedAt) : now;
  const seconds = Math.max(0, Math.floor((end - Date.parse(session.startedAt)) / 1000));
  return `${String(Math.floor(seconds / 60)).padStart(2, "0")}:${String(seconds % 60).padStart(2, "0")}`;
}

export function turnCount(session: RespondentSession): number {
  return session.segments.filter((segment) => segment.speaker === "respondent").length;
}
