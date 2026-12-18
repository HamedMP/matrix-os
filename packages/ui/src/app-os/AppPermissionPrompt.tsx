import { useEffect, useRef } from "react";
import type { AppOsScope } from "@matrix-os/contracts/app-os";
import { Button } from "../Button.js";
import { Dialog } from "../Dialog.js";
import { DialogFooter } from "../DialogFooter.js";
import { DialogTitle } from "../DialogTitle.js";
import { appPermissionCopy } from "./copy.js";

/** One owner approval. Closing it in any way means "Don't allow". */
export function AppPermissionPrompt({ request, onDecision }: {
  request: { name: string; scope: AppOsScope };
  onDecision(allowed: boolean): void;
}) {
  const denyRef = useRef<HTMLButtonElement>(null);
  const copy = appPermissionCopy(request);
  // Runs after the dialog's own effect, which opens it. A new request takes focus off Allow.
  useEffect(() => { denyRef.current?.focus(); }, [request]);
  return (
    <Dialog open onClose={() => onDecision(false)} aria-label={copy.title}>
      <DialogTitle style={{ overflowWrap: "anywhere" }}>{copy.title}</DialogTitle>
      <p style={{ margin: "0 0 8px", fontSize: "0.875rem", fontWeight: 600 }}>{copy.permission}</p>
      <p style={{ margin: 0, fontSize: "0.875rem", lineHeight: 1.5 }}>{copy.warning}</p>
      <p style={{ margin: "12px 0 0", fontSize: "0.8125rem", lineHeight: 1.5, color: "var(--matrix-muted-fg)" }}>
        You can revoke this later in Settings, under App permissions.
      </p>
      <DialogFooter>
        <Button ref={denyRef} variant="secondary" onClick={() => onDecision(false)}>{copy.deny}</Button>
        <Button onClick={() => onDecision(true)}>{copy.allow}</Button>
      </DialogFooter>
    </Dialog>
  );
}
