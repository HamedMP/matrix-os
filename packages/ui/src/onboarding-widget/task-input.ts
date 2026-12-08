import { ONBOARDING_REPO_QUESTION, onboardingTask, parseOnboardingRepoUrl, type OnboardingWidgetEvent, type OnboardingWidgetState } from "@matrix-os/contracts";

export function placeholderFor(state: OnboardingWidgetState): string {
  const screen = state.screen;
  if (screen.kind === "apps") return "Or type an app name…";
  if (screen.kind === "repo") return ONBOARDING_REPO_QUESTION.placeholder;
  if (screen.kind === "question") return onboardingTask(screen.taskId)?.question?.placeholder ?? "Or type what you need…";
  return "Or type what you need…";
}

export function composerEvent(state: OnboardingWidgetState, text: string): OnboardingWidgetEvent {
  if (state.screen.kind === "repo") {
    const repo = parseOnboardingRepoUrl(text);
    if (repo) return { type: "answer.submitted", text: repo.name, context: repo.url };
  }
  return state.screen.kind === "question" ? { type: "answer.submitted", text } : { type: "freeform.submitted", text };
}
