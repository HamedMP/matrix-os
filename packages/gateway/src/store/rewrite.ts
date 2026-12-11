import { StoreError, scanDeterministicSecrets, type StoreScanHit } from "@matrix-os/contracts/store";
import { findingId } from "./publish-state.js";

/**
 * Safe stand-ins that keep code valid: a key becomes empty, people become example data. A match that
 * spans an assignment (`token = "..."`) keeps its name, separator and quotes; only the value goes.
 */
export function replacementFor(hit: Pick<StoreScanHit, "ruleId" | "kind" | "match">): string {
  if (hit.ruleId === "personal.email") return "someone@example.com";
  if (hit.ruleId === "personal.phone") return "+1 555 0100";
  if (hit.kind === "private_file") return "./example";
  const quoted = /(["'])[^"'\n]*\1$/.exec(hit.match);
  if (quoted && quoted.index > 0) return `${hit.match.slice(0, quoted.index)}${quoted[1]}${quoted[1]}`;
  return "";
}

const PEM_END = /-----END (?:RSA |EC |OPENSSH )?PRIVATE KEY-----/g;

/**
 * The deterministic rewriter (R-SC-3): every finding the creator removed (or that was removed
 * automatically) is replaced in the bytes that leave the computer. Findings are re-derived from the
 * checked text and replaced in the full text, so a match spanning lines is covered; a private key
 * loses its whole PEM block. A removal that cannot be applied blocks the submit (`conflict`)
 * instead of uploading the original value. The selected ids belong to this file.
 */
export function rewriteRemovedFindings(
  file: string,
  text: string,
  removedIds: ReadonlySet<string>,
  checkedStarts: Readonly<Record<string, number>> | null,
): { text: string; rewritten: number } {
  if (removedIds.size === 0) return { text, rewritten: 0 };
  const pending = new Set(removedIds);
  const edits: { start: number; end: number; replacement: string }[] = [];
  for (const hit of scanDeterministicSecrets(text)) {
    // Older drafts made one decision for identical matches on the same line. Replay that
    // decision at every matching scanner span in the hash-verified text.
    const id = findingId(file, checkedStarts === null ? { ...hit, start: undefined } : hit);
    if (!removedIds.has(id)) continue;
    const start = hit.start;
    if (checkedStarts !== null && checkedStarts[id] !== start) throw new StoreError("conflict");
    let end = start + hit.match.length;
    let replacement = replacementFor(hit);
    if (hit.ruleId === "secret.private-key") {
      PEM_END.lastIndex = end;
      const close = PEM_END.exec(text);
      if (!close) throw new StoreError("conflict");
      end = close.index + close[0].length;
      replacement = "";
    }
    edits.push({ start, end, replacement });
    pending.delete(id);
  }
  if (pending.size) throw new StoreError("conflict");
  edits.sort((x, y) => x.start - y.start);
  let out = "";
  let cursor = 0;
  let rewritten = 0;
  for (const edit of edits) {
    if (edit.start < cursor) {
      // Already covered by an earlier edit (e.g. inside a removed key block); a partial overlap is unsafe.
      if (edit.end <= cursor) continue;
      throw new StoreError("conflict");
    }
    out += text.slice(cursor, edit.start) + edit.replacement;
    cursor = edit.end;
    rewritten += 1;
  }
  return { text: out + text.slice(cursor), rewritten };
}
