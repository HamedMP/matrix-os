"use client";
/**
 * Owned computers panel pieces with no shared equivalent (status dot,
 * install command). Buttons and inputs are the shared Button/Input.
 */
import { Button } from "../Button";
import { cn } from "../share/share-cn";
import { useCopy } from "../share/use-copy";
import { OWNED_COMPUTER_INSTALL_COMMAND } from "./owned-computers-model";

export function OwnedStatusDot({ status }: { status: "online" | "offline" | "enrolling" }) {
  const tone = status === "online" ? "bg-[#6F8E58]" : status === "enrolling" ? "bg-[#C4A265]" : "bg-[var(--matrix-muted-fg,var(--text-tertiary))] opacity-50";
  return <span aria-hidden="true" className={cn("inline-block size-2 shrink-0 rounded-full", tone)} />;
}

export function InstallCommand() {
  const copy = useCopy();
  return (
    <div className="flex w-full min-w-0 items-center gap-2 rounded-lg border border-[var(--matrix-border,var(--border-subtle))] p-2">
      <code className="min-w-0 flex-1 truncate text-xs" title={OWNED_COMPUTER_INSTALL_COMMAND}>{OWNED_COMPUTER_INSTALL_COMMAND}</code>
      <Button variant="secondary" size="sm" aria-label="Copy install command" onClick={() => copy.copy("install", OWNED_COMPUTER_INSTALL_COMMAND)}>
        {copy.label("install", "Copy")}
      </Button>
    </div>
  );
}
