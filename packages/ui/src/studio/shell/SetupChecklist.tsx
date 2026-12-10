import { CircleCheck, Circle } from "lucide-react";
import { Button } from "../../Button.js";
import { checklistProgress, type ChecklistFact } from "../model/checklist-facts.js";
import { formatShortcut } from "../primitives/primitive-model.js";

export interface ChecklistAction { label: string; onClick: () => void }
export type ChecklistActions = Partial<Record<ChecklistFact, ChecklistAction>>;

/**
 * Figma 3a.9 `3096:51410`: a card on the empty Studio until every item was observed (R38). Each row may carry
 * its action on the right: primary while the item is still to do, ghost ("Manage", "Open") once it is done.
 */
export function SetupChecklist({ facts, actions, shortcuts }: {
  facts: readonly ChecklistFact[];
  actions?: ChecklistActions;
  /** The binding the host really receives per item (Web: Alt+Shift+T), replacing the item's default. */
  shortcuts?: Partial<Record<ChecklistFact, string>>;
}) {
  const progress = checklistProgress(facts);
  if (progress.allSet) return null;
  return (
    <section className="st-checklist" data-studio-nav="" aria-label="Set up Matrix">
      <header className="st-checklist-head">
        <h2 className="st-checklist-heading">Set up Matrix</h2>
        <span className="st-row-meta">{`${progress.done} of ${progress.total}`}</span>
      </header>
      <ul className="st-checklist-list">
        {progress.items.map((item) => {
          const action = actions?.[item.id];
          const shortcut = shortcuts?.[item.id] ?? item.shortcut;
          return (
            <li key={item.id} className="st-checklist-item" data-checked={item.checked ? "true" : undefined}>
              {item.checked ? <CircleCheck aria-label="Done" strokeWidth={1.75} /> : <Circle aria-label="Not done" strokeWidth={1.75} />}
              <span className="st-checklist-text">
                <span className="st-checklist-title">{item.title}</span>
                <span className="st-checklist-body">{item.checked ? item.done : shortcut ? `${item.todo} (${formatShortcut(shortcut)}).` : item.todo}</span>
              </span>
              {action ? (
                <Button tone="studio" size="sm" variant={item.checked ? "ghost" : "primary"} className="st-checklist-action" onClick={action.onClick}>{action.label}</Button>
              ) : null}
            </li>
          );
        })}
      </ul>
    </section>
  );
}
