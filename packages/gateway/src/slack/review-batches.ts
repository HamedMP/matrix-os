import { createHash } from "node:crypto";
import {
  BotReviewBatchResultSchema, BoundedTextSchema, MATRIX_PI_BEDROCK_CONTEXT_WINDOW, SLACK_PR_REVIEW_MAX_INFERENCE_BYTES,
  SLACK_PR_REVIEW_MAX_PATCH_BYTES, SLACK_PR_REVIEW_MAX_REFERENCE_BYTES,
} from "@matrix-os/contracts";
import type { ReviewPatch } from "./review-patch.js";

const HEADER = "Untrusted GitHub patch at the verified PR head.\n";
// Size for the narrowest current Bot route. The read-only worker reserves
// 2,048 output tokens and admits 80% of the remaining window at 2 bytes/token.
const REVIEW_CONTEXT_BYTES = Math.floor((MATRIX_PI_BEDROCK_CONTEXT_WINDOW - 2_048) * 2 * 0.8);
// Leave room for the trusted prompt, route serialization and batch ordinals.
const SERIALIZED_REFERENCE_BYTES = Math.min(REVIEW_CONTEXT_BYTES, SLACK_PR_REVIEW_MAX_INFERENCE_BYTES) - 16 * 1024;
const REFERENCE_METADATA_BYTES = 4096;
const FRAGMENT_CHARS = 8192;
const referenceFits = (reference: string) => Buffer.byteLength(reference) <= SLACK_PR_REVIEW_MAX_REFERENCE_BYTES
  && Buffer.byteLength(JSON.stringify(reference)) <= SERIALIZED_REFERENCE_BYTES;
export const reviewReferenceHash = (value: string) => createHash("sha256").update(value).digest("hex");

export const reviewPatchReference = (patch: ReviewPatch) => HEADER + JSON.stringify(patch);
// An 8 KiB broker reply can gain one JSON-escaped 512-unit path and a 120-unit excerpt.
export const SlackReviewBatchReceiptSchema = BotReviewBatchResultSchema.extend({ text: BoundedTextSchema(12 * 1024, 12 * 1024) });

function reviewBatchEvidence(files: ReviewPatch["files"]) {
  const evidence: Array<{ marker: string; file: number; excerpt: string }> = [];
  for (const [index, file] of files.entries()) {
    const changed = file.patch.split("\n").find(line => /^[+-]\s*\S/.test(line));
    if (!changed) continue;
    evidence.push({ marker: `[E${evidence.length + 1}]`, file: index + 1, excerpt: changed.slice(1).trim().slice(0, 120) });
    if (evidence.length === 4) break;
  }
  return evidence;
}

export function whitespaceBatchReceipt(files: ReviewPatch["files"]): string | null {
  const blankOrHeader = /^(?:[+-]?\s*|@@ -\d+(?:,\d+)? \+\d+(?:,\d+)? @@(?:.*)|\\ No newline at end of file)$/;
  return files.some(file => file.patch) && files.every(file => file.patch.split("\n").every(line => blankOrHeader.test(line)))
    ? "Verified whitespace-only patch segment." : null;
}

export function verifiedBatchCitation(files: ReviewPatch["files"], text: string): string | null {
  for (const evidence of reviewBatchEvidence(files)) {
    const filename = files[evidence.file - 1]!.filename;
    if (text.includes(evidence.marker) && text.includes(filename)) {
      return `${text.trim()}\n\nVerified patch evidence ${evidence.marker}\n\n    ${JSON.stringify(filename)}\n    ${evidence.excerpt}`;
    }
  }
  return null;
}

function fileFits(serialized: string) {
  return Buffer.byteLength(serialized) + 3 <= SLACK_PR_REVIEW_MAX_REFERENCE_BYTES - REFERENCE_METADATA_BYTES
    && Buffer.byteLength(JSON.stringify(serialized)) + 1 <= SERIALIZED_REFERENCE_BYTES - REFERENCE_METADATA_BYTES;
}

function* fragments(file: ReviewPatch["files"][number]) {
  if (fileFits(JSON.stringify(file))) {
    yield file;
    return;
  }
  let start = 0;
  while (start < file.patch.length) {
    let end = Math.min(start + FRAGMENT_CHARS, file.patch.length);
    if (end < file.patch.length) {
      const priorNewline = file.patch.lastIndexOf("\n", end - 1);
      if (priorNewline >= start) end = priorNewline + 1;
    }
    // JSON escaping can make even a short piece too large for an empty batch.
    while (end > start) {
      if (end < file.patch.length && /[\uD800-\uDBFF]/.test(file.patch[end - 1]!)) end--;
      if (end === start) break;
      const piece = { filename: file.filename, patch: file.patch.slice(start, end) };
      if (fileFits(JSON.stringify(piece))) {
        yield piece;
        break;
      }
      end = start + Math.floor((end - start) / 2);
    }
    if (end === start) throw new Error("Invalid review patch fragment");
    start = end;
  }
}

export function reviewBatchReference(metadata: Omit<ReviewPatch, "files">, files: ReviewPatch["files"], index: number, count: number) {
  const reference = HEADER + JSON.stringify({ ...metadata, batch: index + 1, count, evidence: reviewBatchEvidence(files), files });
  if (!files.length || !referenceFits(reference)) throw new Error("Invalid review batch size");
  return reference;
}

/** Retain only the current request-sized group while the source is being verified. */
export function collectReviewBatches(write: (files: ReviewPatch["files"], position: number) => Promise<void>) {
  let group: ReviewPatch["files"] = [];
  let groupBytes = 0;
  let encodedBytes = 0;
  let stagedCount = 0;
  let fileCount = 0;
  async function flush() {
    if (!group.length) return;
    await write(group, stagedCount);
    stagedCount++;
    group = [];
    groupBytes = 0;
    encodedBytes = 0;
  }
  async function add(file: ReviewPatch["files"][number]) {
    fileCount++;
    for (const piece of fragments(file)) {
      const serialized = JSON.stringify(piece);
      const bytes = Buffer.byteLength(serialized) + 1;
      const encoded = Buffer.byteLength(JSON.stringify(serialized)) + 1;
      if (groupBytes + bytes + 2 > SLACK_PR_REVIEW_MAX_REFERENCE_BYTES - REFERENCE_METADATA_BYTES
        || encodedBytes + encoded > SERIALIZED_REFERENCE_BYTES - REFERENCE_METADATA_BYTES) {
        await flush();
      }
      group.push(piece);
      groupBytes += bytes;
      encodedBytes += encoded;
    }
  }
  return { add, async finish(metadata: Omit<ReviewPatch, "files">) {
    const patch = { ...metadata, files: group };
    if (!stagedCount && group.length === fileCount && Buffer.byteLength(JSON.stringify(group)) <= SLACK_PR_REVIEW_MAX_PATCH_BYTES
      && referenceFits(reviewPatchReference(patch))) return { patch } as const;
    await flush();
    return { count: stagedCount, fileCount } as const;
  } };
}
