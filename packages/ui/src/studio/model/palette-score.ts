/**
 * ⌘K ranking (cmdk `filter`): a command named with the typed word ranks above weaker matches. Per query
 * word: whole word 1, word prefix 0.8, substring 0.6, initials (letters on word starts, "otw" → Open
 * Terminal Window) 0.3. Letters scattered inside words do not match: cmdk 1.1.1 never re-sorts groups (it
 * looks them up by internal id while `data-value` holds the heading), so a weak match in an earlier group
 * would sit above a strong one and Enter would open it. Every query word must match or the command is
 * hidden (0); the score is the average.
 */
const WORD_SPLIT = /[\s/._:-]+/;

function isSubsequence(haystack: string, needle: string): boolean {
  let index = 0;
  for (let i = 0; i < haystack.length && index < needle.length; i += 1) {
    if (haystack[i] === needle[index]) index += 1;
  }
  return index === needle.length;
}

function tokenScore(value: string, words: readonly string[], token: string): number {
  if (words.includes(token)) return 1;
  if (words.some((word) => word.startsWith(token))) return 0.8;
  if (value.includes(token)) return 0.6;
  if (token.length > 1 && isSubsequence(words.map((word) => word[0]).join(""), token)) return 0.3;
  return 0;
}

export function paletteMatchScore(value: string, search: string, keywords: readonly string[] = []): number {
  const tokens = search.toLowerCase().split(WORD_SPLIT).filter(Boolean);
  if (tokens.length === 0) return 1;
  const text = [value, ...keywords].join(" ").toLowerCase();
  const words = text.split(WORD_SPLIT).filter(Boolean);
  let total = 0;
  for (const token of tokens) {
    const score = tokenScore(text, words, token);
    if (score === 0) return 0;
    total += score;
  }
  return total / tokens.length;
}
