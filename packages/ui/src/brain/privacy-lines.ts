import type { BrainPrivacyFacts } from "@matrix-os/contracts/brain";

/** Each line is rendered only from the runtime fact behind it (S-5): no claim without its fact. */
export function privacyFactSections(facts: BrainPrivacyFacts) {
  const computer = [`Your notes are Markdown files in ${facts.vaultPath} on ${facts.computerName}.`];
  if (facts.indexLocation === "owner_database") computer.push("The index lives in your own database on this computer.");
  const model = [facts.askRoute
    ? `Ask sends up to ${facts.askRoute.maxSnippets} short snippets (${facts.askRoute.snippetChars.toLocaleString("en-US")} characters each) to ${facts.askRoute.label}.`
    : "Ask isn't connected to an AI route."];
  if (!facts.googleDataToAskRoute) model.push("Mail and calendar snippets aren't sent to this model.");
  const sources: string[] = [];
  if (!facts.onboardingSendsSourceContent) sources.push("Onboarding never sends your mail or files to a model.");
  return { computer, model, sources };
}

export function privacyLines(facts: BrainPrivacyFacts): string[] {
  const { computer, model, sources } = privacyFactSections(facts);
  return [...computer, ...model, ...sources];
}
