import { scanDeterministicSecrets, type StoreScanHit } from "@matrix-os/contracts/store";
import { findingId } from "./publish-state.js";

/** Safe stand-ins that keep code valid: keys become empty strings, people become example data. */
function replacementFor(hit: Pick<StoreScanHit, "ruleId" | "kind">): string {
  if (hit.ruleId === "personal.email") return "someone@example.com";
  if (hit.ruleId === "personal.phone") return "+1 555 0100";
  if (hit.kind === "private_file") return "./example";
  return "";
}

/**
 * The deterministic rewriter (R-SC-3): every finding the creator removed (or that was removed
 * automatically) is replaced in the bytes that leave the computer. Findings are re-derived from the
 * checked text, so an id that no longer matches anything changes nothing.
 */
export function rewriteRemovedFindings(file: string, text: string, removedIds: ReadonlySet<string>): { text: string; rewritten: number } {
  if (removedIds.size === 0) return { text, rewritten: 0 };
  const lines = text.split("\n");
  let rewritten = 0;
  for (const hit of scanDeterministicSecrets(text)) {
    if (!removedIds.has(findingId(file, hit))) continue;
    const index = hit.line - 1;
    const line = lines[index];
    if (line === undefined || !line.includes(hit.match)) continue;
    lines[index] = line.split(hit.match).join(replacementFor(hit));
    rewritten += 1;
  }
  return { text: lines.join("\n"), rewritten };
}
