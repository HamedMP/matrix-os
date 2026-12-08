/**
 * Keeps only citation markers that resolve to a supplied source. `[3]`, `[1][2]` and `[1, 2]` are
 * recognized; unknown numbers are removed from the text (and reported) so no citation can point
 * at something that was not retrieved.
 */
export function resolveCitations(answer: string, sourceCount: number): { text: string; cited: number[]; removed: number } {
  const cited: number[] = [];
  let removed = 0;
  const text = answer.replace(/\[(\d+(?:\s*,\s*\d+)*)\]/g, (_whole, inner: string) => {
    const valid = inner.split(",").map((part) => Number(part.trim())).filter((n) => {
      const ok = Number.isInteger(n) && n >= 1 && n <= sourceCount;
      if (!ok) removed++;
      return ok;
    });
    for (const n of valid) if (!cited.includes(n)) cited.push(n);
    return valid.length > 0 ? valid.map((n) => `[${n}]`).join("") : "";
  }).replace(/[ \t]+([.,;:!?])/g, "$1").replace(/[ \t]{2,}/g, " ").trim();
  return { text, cited, removed };
}

/**
 * The answer exactly as it is returned (at most `maxChars`) with the citations that are in that
 * text. A cut never leaves half a marker, and a citation that only existed past the cut is not
 * reported as cited.
 */
export function resolveReturnedAnswer(answer: string, sourceCount: number, maxChars: number): { text: string; cited: number[]; removed: number } {
  const whole = resolveCitations(answer, sourceCount);
  if (whole.text.length <= maxChars) return whole;
  const cut = whole.text.slice(0, maxChars).replace(/\[[\d,\s]*$/, "").trimEnd();
  const returned = resolveCitations(cut, sourceCount);
  return { text: returned.text, cited: returned.cited, removed: whole.removed };
}
