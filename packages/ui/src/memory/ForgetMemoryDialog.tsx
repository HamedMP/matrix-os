import { useEffect, useId, useState } from "react";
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
          <span><strong>Forget this memory</strong><br /><span style={{ color: "var(--text-secondary)" }}>Matrix may learn it again.</span></span>
        </label>
        <label className="flex items-start gap-2">
          <input type="radio" name={group} checked={suppress} onChange={() => setSuppress(true)} />
          <span><strong>Forget and don't learn it again</strong></span>
        </label>
      </div>
      <p className="mt-4 text-xs" style={{ color: "var(--text-tertiary)" }}>Notes in your brain that mention this are not changed.</p>
      <DialogFooter>
        <Button variant="secondary" onClick={onCancel}>Cancel</Button>
        <Button variant="destructive" onClick={() => onForget(item, suppress)}>Forget</Button>
      </DialogFooter>
    </Dialog>
  );
}
