"use client";

import { useQuery } from "@tanstack/react-query";
import {
  missionOnlyNeedsYou,
  needsYouAction,
  needsYouCategory,
  needsYouFilterChips,
  needsYouMeta,
  type MobileNeedsYouItem,
  type NeedsYouCategory,
  type StudioComputer,
} from "@matrix-os/contracts/mobile";

import { WebInboxRow } from "../m/InboxRow";
import { WebFeatureUnsupportedError } from "./web-mobile-data";
import { readMissionNeedsYou } from "./web-mobile-reach";

export type NeedsYouFilter = "all" | NeedsYouCategory;

/** Mission control's blocked states the WS-4 inbox does not carry (M17.1); empty until the home computer serves them. */
export function useMissionNeedsYou(home: StudioComputer | null): MobileNeedsYouItem[] {
  const activity = useQuery({
    queryKey: ["web-mobile-mission-needs-you", home?.id ?? ""],
    queryFn: () => readMissionNeedsYou(home!),
    enabled: home !== null,
    refetchInterval: 30_000,
    retry: (failures: number, error: unknown) => !(error instanceof WebFeatureUnsupportedError) && failures < 1,
  });
  return activity.data ? missionOnlyNeedsYou(activity.data) : [];
}

/** M17.1 kind filters: All N, then the kinds present. */
export function NeedsYouFilters({ categories, selected, onSelect }: { categories: readonly NeedsYouCategory[]; selected: NeedsYouFilter; onSelect: (filter: NeedsYouFilter) => void }) {
  const chips = needsYouFilterChips(categories);
  return (
    <div role="radiogroup" aria-label="Needs you filter" className="flex gap-2 overflow-x-auto px-4 pb-1 pt-2">
      {chips.map((chip) => {
        const checked = chip.id === selected;
        return (
          <button
            key={chip.id}
            type="button"
            role="radio"
            aria-checked={checked}
            onClick={() => onSelect(chip.id)}
            className={`min-h-9 shrink-0 rounded-full border px-3 text-sm ${checked ? "border-foreground bg-foreground text-background" : "border-border"}`}
          >
            {chip.label}
          </button>
        );
      })}
    </div>
  );
}

/**
 * A mission-control row. Move… opens the Move sheet (M17.3) and Sign in opens Agents and providers; Nudge and Open join with the
 * agent page (M17.6), and a Maybe never acts.
 */
export function WebMissionRow({ item, onMove, onSignIn }: { item: MobileNeedsYouItem; onMove: () => void; onSignIn: () => void }) {
  const label = needsYouAction(item);
  const action = label === "Move…" ? onMove : label === "Sign in" ? onSignIn : null;
  return (
    <WebInboxRow
      testId={`web-mission-row-${item.id}`}
      title={item.title}
      detail={item.detail}
      age={needsYouMeta(item)}
      initial={item.agentLabel}
      actionLabel={action ? label : null}
      outcome={null}
      onAction={action ?? (() => undefined)}
    />
  );
}

export function missionCategory(item: MobileNeedsYouItem): NeedsYouCategory {
  return needsYouCategory(item.kind);
}
