import type { BrainPrivacyFacts } from "@matrix-os/contracts/brain";

/** Each line is rendered only from the runtime fact behind it (S-5): no claim without its fact. */
export function privacyLines(facts: BrainPrivacyFacts): string[] {
  const lines = [`Your notes are Markdown files in ${facts.vaultPath} on ${facts.computerName}.`];
  if (facts.indexLocation === "owner_database") lines.push("The index lives in your own database on this computer.");
  lines.push(facts.askRoute
    ? `Ask sends up to ${facts.askRoute.maxSnippets} short snippets (${facts.askRoute.snippetChars.toLocaleString("en-US")} characters each) to ${facts.askRoute.label}.`
    : "Ask isn't connected to an AI route.");
  if (!facts.googleDataToAskRoute) lines.push("Mail and calendar snippets aren't sent to this model.");
  if (!facts.onboardingSendsSourceContent) lines.push("Onboarding never sends your mail or files to a model.");
  return lines;
}
