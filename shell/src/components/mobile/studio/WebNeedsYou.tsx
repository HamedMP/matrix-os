"use client";

import { useQuery } from "@tanstack/react-query";
import {
  missionOnlyNeedsYou,
  needsYouAction,
  needsYouCategory,
  needsYouFilterChips,
  needsYouMeta,
  type MobileNeedsYouItem,
  type MobilePendingPermission,
  type NeedsYouCategory,
  type StudioComputer,
} from "@matrix-os/contracts/mobile";

import { WebInboxRow } from "../m/InboxRow";
import { WebFeatureUnsupportedError } from "./web-mobile-data";
import { readMissionActivity } from "./web-mobile-reach";

export type NeedsYouFilter = "all" | NeedsYouCategory;

/** Mission control on the home computer: blocked states the WS-4 inbox does not carry (M17.1) and pending permissions (M17.4); empty until it serves them. */
export function useMissionActivity(home: StudioComputer | null): { needsYou: MobileNeedsYouItem[]; approvals: MobilePendingPermission[] } {
  const activity = useQuery({
    queryKey: ["web-mobile-mission-needs-you", home?.id ?? ""],
    queryFn: () => readMissionActivity(home!),
    enabled: home !== null,
    refetchInterval: 30_000,
    retry: (failures: number, error: unknown) => !(error instanceof WebFeatureUnsupportedError) && failures < 1,
  });
  return { needsYou: activity.data ? missionOnlyNeedsYou(activity.data.needsYou) : [], approvals: activity.data?.approvals ?? [] };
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
export function WebMissionRow({ item, onMove, onSignIn, onOpenPage }: { item: MobileNeedsYouItem; onMove: () => void; onSignIn: () => void; onOpenPage: (lineageId: string) => void }) {
  const label = needsYouAction(item);
  const lineageId = item.lineageId;
  // Nudge and Open act on the agent page, which needs the agent's lineage (asked of WS-4).
  const openPage = lineageId && (label === "Nudge" || label === "Open") ? () => onOpenPage(lineageId) : null;
  const action = label === "Move…" ? onMove : label === "Sign in" ? onSignIn : openPage;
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
