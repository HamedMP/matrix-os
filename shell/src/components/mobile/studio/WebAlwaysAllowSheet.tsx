"use client";

import { useState } from "react";
import { alwaysAllowView, type MobilePendingPermission, type StudioComputer } from "@matrix-os/contracts/mobile";

import { Button } from "@/components/ui/button";
import { Drawer, DrawerContent, DrawerDescription, DrawerHeader, DrawerTitle } from "@/components/ui/drawer";
import { createRule } from "./web-mobile-reach";

/**
 * M17.4 Always allow `3327:219876` on Web Mobile: a standing rule for this agent
 * or the whole project. It approves the waiting request now, expires 30 days after
 * its last use and can be revoked. Hard-deny kinds never become rules.
 */
export function WebAlwaysAllowSheet({ home, pending, open, onOpenChange, onDone }: {
  home: StudioComputer;
  pending: MobilePendingPermission;
  open: boolean;
  onOpenChange: (open: boolean) => void;
  onDone: () => void;
}) {
  const view = alwaysAllowView(pending);
  const [scope, setScope] = useState<"agent" | "project">("agent");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const allow = async () => {
    setBusy(true);
    setError(null);
    try {
      await createRule(home, pending, scope);
      onDone();
    } catch (failure: unknown) {
      console.warn("[web-mobile] always allow failed", failure instanceof Error ? failure.name : typeof failure);
      setError("Couldn't save the rule. Try again.");
    } finally {
      setBusy(false);
    }
  };

  return (
    <Drawer open={open} onOpenChange={onOpenChange}>
      <DrawerContent aria-label={view.title}>
        <DrawerHeader className="text-left">
          <DrawerTitle>{view.title}</DrawerTitle>
          <DrawerDescription className="ph-no-capture">{view.summary}</DrawerDescription>
        </DrawerHeader>
        <div className="flex flex-col gap-2 px-5 pb-5">
          <div role="radiogroup" aria-label="Allow for" className="flex flex-col gap-2">
            {view.scopes.map((option) => {
              const checked = option.scope === scope;
              return (
                <button
                  key={option.scope}
                  type="button"
                  role="radio"
                  aria-checked={checked}
                  disabled={view.blocked !== null}
                  onClick={() => setScope(option.scope)}
                  className={`flex min-h-[60px] items-center gap-3 rounded-[12px] border px-3 text-left disabled:opacity-50 ${checked ? "border-foreground bg-[var(--info)]/10" : "border-border"}`}
                >
                  <span aria-hidden="true" className={`size-4 rounded-full border ${checked ? "border-[5px] border-foreground" : "border-muted-foreground"}`} />
                  <span className="flex flex-col">
                    <span className="text-base">{option.title}</span>
                    <span className="text-xs text-muted-foreground">{option.detail}</span>
                  </span>
                </button>
              );
            })}
          </div>
          <p className="text-xs text-muted-foreground">{view.blocked ?? view.footer}</p>
          {error ? <p role="alert" className="text-sm text-destructive">{error}</p> : null}
          <Button className="min-h-12 text-base font-semibold" disabled={view.blocked !== null || busy} onClick={() => void allow()}>Always allow</Button>
        </div>
      </DrawerContent>
    </Drawer>
  );
}
