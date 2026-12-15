import type { InterviewDraft, Topic } from "@matrix-os/contracts/discovery";
import { INTERVIEW_LIMITS } from "@matrix-os/contracts/discovery";

/** Pure draft edits shared by the wizard and its tests. Each returns a new draft. */
export function moveItem<T>(items: readonly T[], from: number, to: number): T[] {
  if (to < 0 || to >= items.length || from === to) return [...items];
  const next = [...items];
  const [item] = next.splice(from, 1);
  next.splice(to, 0, item!);
  return next;
}

export function nextTopicId(topics: readonly Topic[]): string {
  const used = new Set(topics.map((topic) => topic.id));
  for (let n = topics.length + 1; ; n++) if (!used.has(`t${n}`)) return `t${n}`;
}

export function addTopic(draft: InterviewDraft, title: string): InterviewDraft {
  if (!title.trim() || draft.topics.length >= INTERVIEW_LIMITS.topicsMax) return draft;
  return { ...draft, topics: [...draft.topics, { id: nextTopicId(draft.topics), title: title.trim(), required: true, questions: [] }] };
}

export function addGoal(draft: InterviewDraft, goal: string): InterviewDraft {
  if (!goal.trim() || draft.goals.length >= INTERVIEW_LIMITS.goalsMax) return draft;
  return { ...draft, goals: [...draft.goals, goal.trim()] };
}

export type WizardStep = "basics" | "goals" | "audience" | "topics" | "interviewer";
export const WIZARD_STEPS: ReadonlyArray<{ id: WizardStep; label: string }> = [
  { id: "basics", label: "Basics" },
  { id: "goals", label: "Goals" },
  { id: "audience", label: "Audience" },
  { id: "topics", label: "Topics" },
  { id: "interviewer", label: "Interviewer" },
];

export function stepComplete(draft: InterviewDraft, step: WizardStep): boolean {
  switch (step) {
    case "basics": return draft.title.trim().length > 0;
    case "goals": return draft.goals.length > 0;
    case "audience": return draft.audience.teams.length > 0 || draft.audience.publicLink;
    case "topics": return draft.topics.length > 0;
    case "interviewer": return draft.interviewer.name.trim().length > 0;
    default: {
      const exhaustive: never = step;
      return exhaustive;
    }
  }
}

/** React keys for a list of plain strings without using positions: text plus its occurrence number. */
export function occurrenceKeys(items: readonly string[]): string[] {
  const seen = new Map<string, number>();
  return items.map((item) => {
    const n = (seen.get(item) ?? 0) + 1;
    seen.set(item, n);
    return `${item}#${n}`;
  });
}
