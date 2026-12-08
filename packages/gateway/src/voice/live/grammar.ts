/**
 * Spoken grammars matched ONLY against the gateway's final input transcript of the
 * owner's own turn, never against model output (HR-2, TK-8).
 */
function normalize(text: string): string {
  return text.toLowerCase().replace(/[’']/g, "'").replace(/[^a-z' ]+/g, " ").replace(/\s+/g, " ").trim();
}

// Match the original transcript so the phrase's position survives punctuation and spacing.
const END_OF_ANSWER = /(?:^|[^a-z'’])(?:(?:that['’]s|that[^a-z'’]+is)[^a-z'’]+(?:it|all)|(?:i['’]m|i[^a-z'’]+am)[^a-z'’]+done)[^a-z'’]*$/i;

/** "…and I always forget birthdays, that's it" → the answer without the closing phrase. */
export function matchEndOfAnswer(transcript: string): { ended: boolean; answer: string } {
  const match = END_OF_ANSWER.exec(transcript);
  if (!match) return { ended: false, answer: transcript.trim() };
  const kept = transcript.slice(0, match.index).replace(/[,;:\s]+$/, "").trim();
  return { ended: true, answer: kept };
}

const CONFIRM = new Set(["yes", "yeah", "yep", "confirm", "confirmed", "do it", "go ahead", "approve", "approved"]);
const CANCEL = new Set(["no", "nope", "cancel", "stop", "don't", "do not", "never mind"]);
const HEDGES = /\b(but|wait|hold on|not|unless|actually|except|maybe)\b/;

/**
 * TK-8 confirm grammar: "yes", "yes delete it", "confirm" confirm; "no", "cancel"
 * cancel; anything hedged ("yes but wait") or unclear is null, so the card stays.
 */
export function matchConfirmGrammar(transcript: string): "confirm" | "cancel" | null {
  const text = normalize(transcript);
  if (!text || text.length > 120) return null;
  if (CANCEL.has(text) || /^(no|cancel|stop)\b/.test(text)) return HEDGES.test(text.replace(/^no\b/, "")) && !/^(no|cancel)$/.test(text) ? null : "cancel";
  if (HEDGES.test(text)) return null;
  for (const phrase of CONFIRM) {
    if (text === phrase || text.startsWith(`${phrase} `)) return "confirm";
  }
  return null;
}
