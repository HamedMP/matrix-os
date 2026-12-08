import type { Handover, HandoverPreview, HandoverStepName } from "@matrix-os/contracts";

/** Frame 23.7 "Hand over <org>": derived once here, shared by every renderer. */

const plural = (count: number, one: string, many = `${one}s`) => `${count} ${count === 1 ? one : many}`;

/** What moves, stated from the server's counts; an empty set says so instead of claiming a transfer. */
export function handoverChecklist(preview: HandoverPreview): string[] {
  const org = preview.organizationName;
  return [
    preview.computers > 0 ? `${plural(preview.computers, "computer")} and their apps, agents and skills` : "No computers held by you to move",
    preview.templates > 0 ? `${plural(preview.templates, "template")} and their policies, copied into ${org}` : "No templates to copy",
    "Integrations: reconnect any you set up under your own accounts",
    `Billing stays with ${org}`,
  ];
}

export function canSubmitHandover(input: { preview: HandoverPreview; toActorId: string | null; confirmName: string }): boolean {
  return input.preview.blockedReason === null && input.toActorId !== null
    && input.preview.candidates.some((candidate) => candidate.actorId === input.toActorId)
    && input.confirmName.trim() === input.preview.organizationName.trim();
}

const STEP_LABEL: Record<HandoverStepName, string> = {
  computers: "Computers",
  templates: "Templates",
  integrations: "Integrations",
  engagement: "Your access",
};

/** One line per step for the progress list. */
export function handoverProgress(handover: Handover): Array<{ step: HandoverStepName; label: string; state: "pending" | "done" | "failed" }> {
  return handover.steps.map((step) => {
    let detail = "";
    if (step.state === "done") {
      if (step.step === "integrations" && step.notTracked) detail = " · not tracked by Matrix yet";
      else if (step.step === "engagement") detail = handover.keepReadonly ? " · read-only for 30 days" : " · ended";
      else if (step.count !== undefined) detail = step.count === 0 ? " · nothing to move" : ` · ${step.count} moved`;
    } else if (step.state === "failed") {
      detail = " · paused, retrying";
    }
    return { step: step.step, label: `${STEP_LABEL[step.step]}${detail}`, state: step.state };
  });
}
