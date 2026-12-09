"use client";

import { useQuery } from "@tanstack/react-query";
import { useState } from "react";
import { moveSheetView, type StudioComputer } from "@matrix-os/contracts/mobile";

import { Button } from "@/components/ui/button";
import { Drawer, DrawerContent, DrawerDescription, DrawerHeader, DrawerTitle } from "@/components/ui/drawer";
import { TerminalAgentLogo } from "@/components/terminal/TerminalAgentLogo";
import { isTerminalAgentId } from "@/components/terminal/terminal-agent-options";
import { WebFeatureUnsupportedError } from "./web-mobile-data";
import { readMoveOptions, startMove } from "./web-mobile-reach";

/**
 * M17.3 Move to another harness `3327:219780` on Web Mobile: pick where the agent
 * continues; it keeps its worktree and brief, and the old session stops last.
 */
export function WebMoveSheet({ home, nodeId, open, onOpenChange, onMoved }: {
  home: StudioComputer;
  nodeId: string;
  open: boolean;
  onOpenChange: (open: boolean) => void;
  onMoved: () => void;
}) {
  const options = useQuery({
    queryKey: ["web-mobile-move-options", home.id, nodeId],
    queryFn: () => readMoveOptions(home, nodeId),
    enabled: open,
    retry: (failures: number, error: unknown) => !(error instanceof WebFeatureUnsupportedError) && failures < 1,
  });
  const [picked, setPicked] = useState<number | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const view = options.data ? moveSheetView(options.data) : null;
  const selected = picked ?? view?.defaultIndex ?? -1;

  const move = async () => {
    const option = options.data?.options[selected];
    if (!option) return;
    setBusy(true);
    setError(null);
    try {
      await startMove(home, nodeId, option);
      onMoved();
    } catch (failure: unknown) {
      console.warn("[web-mobile] move failed", failure instanceof Error ? failure.name : typeof failure);
      setError("Couldn't move it. Try again.");
    } finally {
      setBusy(false);
    }
  };

  return (
    <Drawer open={open} onOpenChange={onOpenChange}>
      <DrawerContent aria-label={view?.title ?? "Move"}>
        <DrawerHeader className="text-left">
          <DrawerTitle>{view?.title ?? "Move"}</DrawerTitle>
          {view?.subtitle ? <DrawerDescription>{view.subtitle}</DrawerDescription> : null}
        </DrawerHeader>
        <div className="flex flex-col gap-2 px-5 pb-5">
          {options.error ? <p role="alert" className="text-sm">{options.error instanceof WebFeatureUnsupportedError ? `Update Matrix on ${home.label} to move agents.` : "Couldn't load where it can move."}</p> : null}
          {view ? (
            <div role="radiogroup" aria-label="Move to" className="flex flex-col gap-2">
              {view.options.map((option, index) => (
                <button
                  key={option.title}
                  type="button"
                  role="radio"
                  aria-checked={index === selected}
                  disabled={option.disabled}
                  onClick={() => setPicked(index)}
                  className={`flex min-h-[60px] items-center gap-3 rounded-[12px] border px-3 text-left disabled:opacity-50 ${index === selected ? "border-foreground bg-[var(--info)]/10" : "border-border"}`}
                >
                  <span aria-hidden="true" className={`size-4 rounded-full border ${index === selected ? "border-[5px] border-foreground" : "border-muted-foreground"}`} />
                  {isTerminalAgentId(option.harness) ? <TerminalAgentLogo agent={option.harness} compact /> : null}
                  <span className="flex flex-col">
                    <span className="text-base">{option.title}</span>
                    <span className="text-xs text-muted-foreground">{option.detail}</span>
                  </span>
                </button>
              ))}
            </div>
          ) : null}
          {view ? <p className="text-xs text-muted-foreground">{view.footer}</p> : null}
          {error ? <p role="alert" className="text-sm text-destructive">{error}</p> : null}
          <Button className="min-h-12 text-base font-semibold" disabled={!view || selected < 0 || busy} onClick={() => void move()}>
            {view && selected >= 0 ? view.buttonLabel(selected) : "Move"}
          </Button>
        </div>
      </DrawerContent>
    </Drawer>
  );
}
