import { CircleCheck, Circle } from "lucide-react";
import { checklistProgress, type ChecklistFact } from "../model/checklist-facts.js";
import { Kbd } from "../primitives/Kbd.js";
import { formatShortcut } from "../primitives/primitive-model.js";

/** Figma 3a.9 `3096:51410`: lives on the empty Studio until every item was observed (R38). */
export function SetupChecklist({ facts }: { facts: readonly ChecklistFact[] }) {
  const progress = checklistProgress(facts);
  if (progress.allSet) return null;
  return (
    <section className="st-checklist" aria-label="Set up Matrix">
      <header className="st-checklist-head">
        <h2 className="st-empty-title">Set up Matrix</h2>
        <span className="st-row-meta">{`${progress.done} of ${progress.total}`}</span>
      </header>
      <ul className="st-checklist-list">
        {progress.items.map((item) => (
          <li key={item.id} className="st-checklist-item" data-checked={item.checked ? "true" : undefined}>
            {item.checked ? <CircleCheck aria-label="Done" strokeWidth={1.75} /> : <Circle aria-label="Not done" strokeWidth={1.75} />}
            <span className="st-checklist-text">
              <span className="st-checklist-title">{item.title}</span>
              <span className="st-checklist-body">{item.checked ? item.done : item.shortcut ? `${item.todo} (${formatShortcut(item.shortcut)}).` : item.todo}</span>
            </span>
          </li>
        ))}
      </ul>
      <p className="st-checklist-keys"><Kbd shortcut="Mod+T" /> terminal <Kbd shortcut="Mod+N" /> chat <Kbd shortcut="Mod+K" /> everything else</p>
    </section>
  );
}
