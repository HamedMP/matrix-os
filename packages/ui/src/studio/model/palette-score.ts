/**
 * ⌘K ranking (cmdk `filter`): a command named with the typed word ranks above one whose letters merely
 * appear in order. Per query word: whole word 1, word prefix 0.8, substring 0.6, scattered letters ≤ 0.2;
 * every query word must match somewhere or the command is hidden (0). The score is the average.
 */
const WORD_SPLIT = /[\s/._:-]+/;

function subsequenceScore(haystack: string, needle: string): number {
  let index = 0;
  let first = -1;
  for (let i = 0; i < haystack.length && index < needle.length; i += 1) {
    if (haystack[i] === needle[index]) {
      if (first < 0) first = i;
      index += 1;
    }
  }
  if (index < needle.length) return 0;
  return 0.2 * Math.min(1, needle.length / Math.max(1, haystack.length - first));
}

function tokenScore(value: string, words: readonly string[], token: string): number {
  if (words.includes(token)) return 1;
  if (words.some((word) => word.startsWith(token))) return 0.8;
  if (value.includes(token)) return 0.6;
  return subsequenceScore(value, token);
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
