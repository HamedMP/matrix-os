import { useEffect, useId, useState } from "react";
import { Delete02Icon } from "@hugeicons/core-free-icons";
import { HugeiconsIcon } from "@hugeicons/react";
import type { MemoryItem, MemoryUsage } from "@matrix-os/contracts";
import { Button } from "../Button.js";
import { Dialog } from "../Dialog.js";
import { DialogFooter } from "../DialogFooter.js";
import { DialogTitle } from "../DialogTitle.js";
import { memoryUsedByLine } from "./memory-copy.js";

function truncate(text: string, max = 60): string {
  return text.length > max ? `${text.slice(0, max - 1)}…` : text;
}

/** L12.4 (3187:144639): names where the memory is used and offers forget, or forget and don't learn again. */
export function ForgetMemoryDialog({ item, loadUsages, onCancel, onForget }: {
  item: MemoryItem | null;
  loadUsages(id: string): Promise<MemoryUsage[]>;
  onCancel(): void;
  onForget(item: MemoryItem, suppress: boolean): void;
}) {
  const [suppress, setSuppress] = useState(false);
  const [usages, setUsages] = useState<MemoryUsage[] | null>(null);
  const [usagesFailed, setUsagesFailed] = useState(false);
  const [attempt, setAttempt] = useState(0);
  const group = useId();
  // The host keys this dialog by memory id, so a different memory starts with fresh state.
  useEffect(() => {
    if (!item) return;
    let current = true;
    loadUsages(item.id).then((value) => { if (current) { setUsages(value); setUsagesFailed(false); } }).catch((cause: unknown) => {
      console.warn("[memory] Usages failed:", cause instanceof Error ? cause.name : "UnknownError");
      if (current) setUsagesFailed(true);
    });
    return () => { current = false; };
  }, [item, loadUsages, attempt]);
  if (!item) return null;
  return (
    <Dialog open onClose={onCancel} aria-label="Forget memory">
      <DialogTitle>Forget “{truncate(item.content)}”?</DialogTitle>
      <p className="mt-2 flex items-center gap-2 text-sm" style={{ color: "var(--text-secondary)" }} data-testid="forget-used-by">
        {usages ? memoryUsedByLine(usages) : usagesFailed ? "Couldn't check where this is used." : "Checking where this is used…"}
        {!usages && usagesFailed ? <button type="button" className="underline" onClick={() => { setUsagesFailed(false); setAttempt((value) => value + 1); }}>Retry</button> : null}
      </p>
      <div role="radiogroup" aria-labelledby={group} className="mt-4 flex flex-col gap-2 text-sm">
        <span id={group} className="sr-only">How to forget</span>
        <label className="flex items-start gap-2">
          <input type="radio" name={group} checked={!suppress} onChange={() => setSuppress(false)} />
          <span><strong>Forget this memory</strong><br /><span className="text-xs" style={{ color: "var(--text-secondary)" }}>May be re-learned if mentioned.</span></span>
        </label>
        <label className="flex items-start gap-2">
          <input type="radio" name={group} checked={suppress} onChange={() => setSuppress(true)} />
          <span><strong>Forget and don't learn it again</strong><br /><span className="text-xs" style={{ color: "var(--text-secondary)" }}>Adds a rule to keep forgotten.</span></span>
        </label>
      </div>
      <p className="mt-4 text-xs" style={{ color: "var(--text-tertiary)" }}>Brain notes stay untouched.</p>
      <DialogFooter>
        <Button variant="ghost" onClick={onCancel}>Cancel</Button>
        <Button variant="destructive" onClick={() => onForget(item, suppress)}>
          <HugeiconsIcon icon={Delete02Icon} size={14} strokeWidth={1.8} aria-hidden="true" />Forget
        </Button>
      </DialogFooter>
    </Dialog>
  );
}
