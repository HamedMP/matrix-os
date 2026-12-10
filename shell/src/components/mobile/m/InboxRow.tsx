import { Button } from "@/components/ui/button";

/** Web twin of M/Inbox row `3212:226785`. */
export function WebInboxRow({ title, detail, age, actionLabel, outcome, onAction, testId, initial }: {
  title: string; detail: string; age: string;
  /** No action: the row is informational (a mission-control Maybe, or a state handled elsewhere). */
  actionLabel: string | null; outcome: string | null; onAction: () => void; testId: string;
  /** The avatar letter; defaults to the detail line's first letter. */
  initial?: string;
}) {
  return (
    // ph-no-capture: item titles can hold commands, paths and URLs; never in session replay.
    <div data-testid={testId} className="ph-no-capture flex min-h-[60px] items-center gap-3 px-4 py-3">
      <span className="flex size-10 shrink-0 items-center justify-center rounded-full bg-secondary text-sm font-medium" aria-hidden>
        {(initial ?? detail).slice(0, 1).toUpperCase()}
      </span>
      <span className="min-w-0 flex-1">
        <span className="line-clamp-2 block font-medium">{title}</span>
        <span className="line-clamp-2 block text-xs text-muted-foreground">{detail}</span>
        <span className="block text-xs text-muted-foreground/70">{age}</span>
      </span>
      {outcome ? <span className="max-w-32 text-right text-xs text-muted-foreground">{outcome}</span> : actionLabel ? (
        <Button onClick={onAction} className="min-h-11">{actionLabel}</Button>
      ) : null}
    </div>
  );
}
