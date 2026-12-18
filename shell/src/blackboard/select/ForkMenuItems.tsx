"use client";

/**
 * Fork entries in the host's block menu (spec 2797 → rung 4). On a built-in
 * block: "Fork this block", or "Use my fork everywhere" once the owner has a
 * fork of it. On a fork: a status label naming what it came from, the merge
 * offer when Matrix updated the original ("Merge Matrix's update" or "Keep my
 * version", never applied on its own), and "Reset to Matrix default".
 */
import { CopyIcon, GitBranchIcon, GitGraphIcon, RefreshCcwIcon } from "../../lib/hugeicons";
import { DropdownMenuItem, DropdownMenuLabel, DropdownMenuSeparator } from "@matrix-os/ui/dropdown-menu";
import { forkLabel, isForkable, type ForkControl } from "./useForks";

export interface ForkMenuItemsProps {
  /** The block type of the node the menu is open on. */
  type: string;
  forks: ForkControl;
}

export function ForkMenuItems({ type, forks }: ForkMenuItemsProps) {
  const own = forks.forks.find((fork) => fork.type === type);
  if (own) {
    const label = forkLabel(own.forkedFrom.type);
    return (
      <>
        <DropdownMenuSeparator />
        <DropdownMenuLabel className="bb-menu-status" data-offer={own.offer ? "" : undefined}>
          {own.offer ? `Matrix updated ${label}` : `Your fork of ${label}`}
        </DropdownMenuLabel>
        {own.offer ? (
          <>
            <DropdownMenuItem disabled={forks.pending} onSelect={() => forks.merge(own)}>
              <GitGraphIcon aria-hidden />
              Merge Matrix&apos;s update
            </DropdownMenuItem>
            <DropdownMenuItem disabled={forks.pending} onSelect={() => forks.keep(own)}>
              Keep my version
            </DropdownMenuItem>
          </>
        ) : null}
        <DropdownMenuItem disabled={forks.pending} onSelect={() => forks.reset(own)}>
          <RefreshCcwIcon aria-hidden />
          Reset to Matrix default
        </DropdownMenuItem>
      </>
    );
  }
  if (!isForkable(type)) return null;
  const mine = forks.forks.find((fork) => fork.forkedFrom.type === type);
  return (
    <>
      <DropdownMenuSeparator />
      {mine ? (
        <DropdownMenuItem disabled={forks.pending} onSelect={() => forks.use(mine)}>
          <GitBranchIcon aria-hidden />
          Use my fork everywhere
        </DropdownMenuItem>
      ) : (
        <DropdownMenuItem disabled={forks.pending} onSelect={() => forks.fork(type)}>
          <CopyIcon aria-hidden />
          Fork this block
        </DropdownMenuItem>
      )}
    </>
  );
}
