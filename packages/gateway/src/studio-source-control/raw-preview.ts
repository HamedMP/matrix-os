import { isAbsolute, resolve } from "node:path";
import { STUDIO_SOURCE_CONTROL_MAX_LINE, type StudioSourceControlDiff } from "@matrix-os/contracts/studio";
import { diffIndices } from "node-diff3";
import { GalleryFileTooLargeError, isSupportedGalleryComponent } from "../app-gallery/pinned-directory.js";
import { SourceControlError } from "./errors.js";
import { readHeadBlob } from "./preview-objects.js";
import { readPreviewFile, withPreviewRepository } from "./preview-repository.js";

const FILE_BYTES = 32 * 1024;
const FILE_LINES = 400;
const EMPTY = Buffer.alloc(0);

export interface RawPreviewOptions {
  /** The revalidated registered project root. Required for a linked worktree. */
  repositoryRoot?: string;
  signal?: AbortSignal;
}

function splitText(bytes: Buffer): string[] | null {
  if (bytes.includes(0)) return null;
  const text = bytes.toString("utf8");
  if (!Buffer.from(text).equals(bytes)) return null;
  const lines = text.match(/[^\n]*\n|[^\n]+$/g) ?? [];
  return lines.length <= FILE_LINES ? lines : null;
}

function diffRawText(path: string, before: Buffer, after: Buffer): StudioSourceControlDiff {
  const original = splitText(before);
  const current = splitText(after);
  if (!original || !current) return { path, hunks: [], truncated: true };
  // diffIndices keys its lookup by line text. Prefix the keys so file text
  // cannot collide with inherited JavaScript property names.
  const changes = diffIndices(original.map((line) => `\0${line}`), current.map((line) => `\0${line}`));
  let truncated = false;
  const displayLine = (line: string) => {
    const text = line.replace(/\n$/, "");
    if (text.length > STUDIO_SOURCE_CONTROL_MAX_LINE) truncated = true;
    return text.slice(0, STUDIO_SOURCE_CONTROL_MAX_LINE);
  };
  const hunks: StudioSourceControlDiff["hunks"] = changes.map(({ buffer1: [oldOffset, oldCount], buffer2: [newOffset, newCount] }) => ({
    header: `@@ -${oldCount ? oldOffset + 1 : oldOffset},${oldCount} +${newCount ? newOffset + 1 : newOffset},${newCount} @@`,
    lines: [
      ...original.slice(oldOffset, oldOffset + oldCount).map((line, index) => ({
        kind: "del" as const, oldLine: oldOffset + index + 1, newLine: null, text: displayLine(line),
      })),
      ...current.slice(newOffset, newOffset + newCount).map((line, index) => ({
        kind: "add" as const, oldLine: null, newLine: newOffset + index + 1, text: displayLine(line),
      })),
    ],
  }));
  return { path, hunks, truncated };
}

export async function readRawPreview(gitCommand: string, checkout: string, path: string, options: RawPreviewOptions): Promise<StudioSourceControlDiff> {
  const repositoryRoot = options.repositoryRoot ?? checkout;
  const segments = path.split("/");
  if (path.length > 1024 || !segments.every((part) => isSupportedGalleryComponent(part) && part.toLowerCase() !== ".git")) {
    throw new SourceControlError("invalid_request");
  }
  if (![checkout, repositoryRoot].every((root) => isAbsolute(root) && resolve(root) === root)) {
    throw new SourceControlError("not_a_repository");
  }
  // Share one deadline across the complete read, including the identity recheck.
  const timeout = AbortSignal.timeout(8_000);
  const signal = options.signal ? AbortSignal.any([options.signal, timeout]) : timeout;
  try {
    signal.throwIfAborted();
    const diff = await withPreviewRepository(checkout, repositoryRoot, async ({ checkout: pinned, objects, head }) => {
      const current = await readPreviewFile(pinned, segments, FILE_BYTES).catch((error: unknown) => {
        if (error instanceof GalleryFileTooLargeError) throw new SourceControlError("too_large");
        throw error;
      });
      signal.throwIfAborted();
      const baseline = head ? await readHeadBlob(gitCommand, objects, head, segments, FILE_BYTES, signal) : null;
      if ((!baseline && !current) || (baseline && current && baseline.equals(current))) {
        throw new SourceControlError("invalid_request");
      }
      return diffRawText(path, baseline ?? EMPTY, current ?? EMPTY);
    });
    signal.throwIfAborted();
    return diff;
  } catch (error: unknown) {
    if (options.signal?.aborted) options.signal.throwIfAborted();
    if (error instanceof SourceControlError) throw error;
    console.warn("[studio-source-control] automatic preview unavailable", error instanceof Error ? error.name : typeof error);
    throw new SourceControlError("unavailable");
  }
}
