import { createHash } from "node:crypto";
import {
  MATRIX_PI_BEDROCK_CONTEXT_WINDOW, SLACK_PR_REVIEW_MAX_INFERENCE_BYTES,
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

function* fragments(file: ReviewPatch["files"][number]) {
  let start = 0;
  while (start < file.patch.length) {
    let end = Math.min(start + FRAGMENT_CHARS, file.patch.length);
    if (end < file.patch.length) {
      const priorNewline = file.patch.lastIndexOf("\n", end - 1);
      if (priorNewline >= start) end = priorNewline + 1;
      else if (/[\uD800-\uDBFF]/.test(file.patch[end - 1]!)) end--;
    }
    yield { filename: file.filename, patch: file.patch.slice(start, end) };
    start = end;
  }
}

export function reviewBatchReference(metadata: Omit<ReviewPatch, "files">, files: ReviewPatch["files"], index: number, count: number) {
  const reference = HEADER + JSON.stringify({ ...metadata, batch: index + 1, count, files });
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
    const serializedFile = JSON.stringify(file);
    const pieces = Buffer.byteLength(serializedFile) + 3 <= SLACK_PR_REVIEW_MAX_REFERENCE_BYTES - REFERENCE_METADATA_BYTES
      && Buffer.byteLength(JSON.stringify(serializedFile)) + 1 <= SERIALIZED_REFERENCE_BYTES - REFERENCE_METADATA_BYTES
      ? [file] : fragments(file);
    for (const piece of pieces) {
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
