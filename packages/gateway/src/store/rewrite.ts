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
 * instead of uploading the original value. Ids of other files' findings are ignored.
 */
export function rewriteRemovedFindings(file: string, text: string, removedIds: ReadonlySet<string>): { text: string; rewritten: number } {
  if (removedIds.size === 0) return { text, rewritten: 0 };
  const lineStarts = [0];
  for (let i = 0; i < text.length; i += 1) if (text.charCodeAt(i) === 10) lineStarts.push(i + 1);
  const edits: { start: number; end: number; replacement: string }[] = [];
  // The same text can match twice on one line: each occurrence searches after the previous one.
  const nextFrom = new Map<string, number>();
  for (const hit of scanDeterministicSecrets(text)) {
    const key = `${hit.ruleId}\0${hit.line}\0${hit.match}`;
    const from = nextFrom.get(key) ?? lineStarts[hit.line - 1];
    const start = from === undefined ? -1 : text.indexOf(hit.match, from);
    if (start >= 0) nextFrom.set(key, start + hit.match.length);
    if (!removedIds.has(findingId(file, hit))) continue;
    if (start < 0) throw new StoreError("conflict");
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
  }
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
