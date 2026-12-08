import type { Question, QuestionnaireDraft, QuestionType } from "@matrix-os/contracts/discovery";

/** Drops empty and repeated options typed in the editor, so the saved draft is what people see. */
export function cleanDraft(draft: QuestionnaireDraft): QuestionnaireDraft {
  return {
    ...draft,
    questions: draft.questions.map((q) => (q.type === "single" || q.type === "multi" ? { ...q, options: [...new Set(q.options.map((o) => o.trim()).filter(Boolean))] } : q)),
  };
}

export function blankQuestion(type: QuestionType, existing: readonly Question[]): Question {
  const used = new Set(existing.map((q) => q.id));
  let n = existing.length + 1;
  while (used.has(`q${n}`)) n += 1;
  const base = { id: `q${n}`, prompt: "New question", required: false };
  if (type === "single" || type === "multi") return { ...base, type, options: ["Option 1", "Option 2"], allowOther: false };
  return { ...base, type } as Question;
}

