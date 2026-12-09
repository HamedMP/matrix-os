import type { ReviewBatch, ReviewComment } from "@matrix-os/contracts/agents-orchestration";

const basename = (path: string) => path.split("/").pop() || path;

/** "reconnect.ts:41" (or the file alone for whole-file comments). */
export function commentLocation(comment: Pick<ReviewComment, "path" | "line" | "endLine">): string {
  if (comment.line === null) return basename(comment.path);
  return comment.endLine && comment.endLine !== comment.line ? `${basename(comment.path)}:${comment.line}-${comment.endLine}` : `${basename(comment.path)}:${comment.line}`;
}

/** "1 of 3 addressed by fix-ci in 3e1f2a9": counted from the comments, never claimed. */
export function reviewFooter(batch: ReviewBatch): string {
  const addressed = batch.comments.filter((comment) => comment.addressedCommit !== null);
  const base = `${addressed.length} of ${batch.comments.length} addressed`;
  if (addressed.length === 0) return base;
  const by = [...new Set(addressed.map((comment) => `${comment.addressedBy?.name ?? "an agent"} in ${comment.addressedCommit}`))];
  return `${base} by ${by.join(", ")}`;
}
