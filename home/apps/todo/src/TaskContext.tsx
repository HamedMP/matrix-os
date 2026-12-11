import { Check, Square } from "lucide-react";
import type { Task } from "./todo-model";

export function taskSourceLabel(kind: string | undefined): string | null {
  switch (kind) {
    case "brain_capture": return "Brain capture";
    case "mail": return "Mail";
    case "chores": return "Chores";
    case "note": return "Note";
    case "telegram": return "Telegram";
    case "subscriptions": return "Subscriptions";
    default: return null;
  }
}

export function TaskContext({ task }: { task: Task }) {
  const source = taskSourceLabel(task.source_kind);
  const linkedNote = task.linked_note_path?.split("/").at(-1)?.replace(/\.md$/i, "");
  const steps: { index: number; done: boolean; text: string }[] = [];
  for (const match of task.notes.matchAll(/^[ \t]*[-*] \[([ xX])\] ([^\r\n]+)$/gm)) {
    steps.push({ index: match.index!, done: match[1] !== " ", text: match[2]! });
    if (steps.length === 20) break;
  }
  return <>
    {(source || linkedNote) && <dl className="todo-task-context">
      {source && <div><dt>From</dt><dd>{source}</dd></div>}
      {linkedNote && <div><dt>Linked note</dt><dd>{linkedNote}</dd></div>}
    </dl>}
    {steps.length > 0 && <section className="todo-task-steps">
      <h2>Steps</h2>
      <ul aria-label="Steps">
        {steps.map((step) => <li key={step.index}>
          {step.done ? <Check size={14} aria-hidden="true" /> : <Square size={14} aria-hidden="true" />}
          <span className="todo-sr-only">{step.done ? "Completed: " : "Open: "}</span>{step.text}
        </li>)}
      </ul>
    </section>}
  </>;
}
