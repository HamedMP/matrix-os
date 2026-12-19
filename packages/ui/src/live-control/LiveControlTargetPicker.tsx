import { Button } from "../Button.js";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "../Select.js";

export interface LiveControlTarget { value: string; label: string }

/**
 * Lets the owner choose what Live Control drives before a session starts: the
 * Matrix Browser, or an app on their own computer where the host can reach one.
 * The owner picks; the model never does.
 */
export function LiveControlTargetPicker({ value, targets, onChange, onOpen, notice }: {
  value: string;
  targets: LiveControlTarget[];
  onChange(value: string): void;
  /** The list is about to show, so the host can refresh it. */
  onOpen?(): void;
  /** Shown when the chosen target needs something from the owner first. */
  notice?: { text: string; action: string; onAction(): void };
}) {
  return (
    <div className="mlc-target">
      <Select value={value} onValueChange={onChange} onOpenChange={(open) => { if (open) onOpen?.(); }}>
        <SelectTrigger aria-label="What Live Control drives" size="sm" className="mlc-target-trigger">
          <SelectValue />
        </SelectTrigger>
        <SelectContent position="popper" align="start" sideOffset={4} className="ph-no-capture">
          {targets.map((target) => <SelectItem key={target.value} value={target.value}>{target.label}</SelectItem>)}
        </SelectContent>
      </Select>
      {notice ? (
        <p className="mlc-target-notice" role="status">
          <span>{notice.text}</span>
          <Button variant="secondary" size="sm" onClick={notice.onAction}>{notice.action}</Button>
        </p>
      ) : null}
    </div>
  );
}
