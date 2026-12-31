/**
 * Spoken grammars matched ONLY against the gateway's final input transcript of the
 * owner's own turn, never against model output (HR-2, TK-8).
 */
function normalize(text: string): string {
  return text.toLowerCase().replace(/[’']/g, "'").replace(/[^a-z' ]+/g, " ").replace(/\s+/g, " ").trim();
}

const END_OF_ANSWER = /(?:^|\s)(?:that's it|that is it|that's all|that is all|i'm done|i am done)$/;

/** "…and I always forget birthdays, that's it" → the answer without the closing phrase. */
export function matchEndOfAnswer(transcript: string): { ended: boolean; answer: string } {
  const normalized = normalize(transcript);
  const match = END_OF_ANSWER.exec(normalized);
  if (!match) return { ended: false, answer: transcript.trim() };
  // Cut the phrase from the original text by length of the normalized tail, keeping the owner's punctuation.
  const words = match[0].trim().split(" ").length;
  const kept = transcript.trim().split(/\s+/).slice(0, -words).join(" ").replace(/[,;:\s]+$/, "");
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
