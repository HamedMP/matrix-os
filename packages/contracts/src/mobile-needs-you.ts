import { z } from "zod/v4";

import { MobilePendingPermissionSchema, type MobilePendingPermission } from "./mobile-mission-actions.js";

/**
 * M17.1 Needs you (`3326:219483`) on phones: the blocked states mission control
 * adds to the Inbox, their actions and the kind filters, shared by Native and Web
 * Mobile.
 *
 * swarm-stub: mirrors WS-4's `NeedsYouItemSchema` (`@matrix-os/contracts/agents-mission`,
 * draft #4264, `agents.activity.get` → `needsYou`), read leniently. Replace with
 * the producer's schema when it lands (D23).
 */
export const MOBILE_NEEDS_YOU_KINDS = ["question", "permission", "auth", "out_of_usage", "stalled", "deadlock", "maybe_input"] as const;
export type MobileNeedsYouKind = (typeof MOBILE_NEEDS_YOU_KINDS)[number];

export const MobileNeedsYouItemSchema = z.object({
  id: z.string().min(1).max(128),
  kind: z.enum(MOBILE_NEEDS_YOU_KINDS),
  nodeId: z.string().min(1).max(128),
  /** The agent page to open (M17.6). Asked of WS-4; absent until #4264 adds it. */
  lineageId: z.string().min(1).max(128).optional(),
  agentLabel: z.string().max(80),
  harness: z.string().max(32),
  computerName: z.string().max(64),
  title: z.string().max(160),
  detail: z.string().max(160),
  actionTarget: z.string().max(40).nullable(),
  at: z.string().max(40),
});
export type MobileNeedsYouItem = z.infer<typeof MobileNeedsYouItemSchema>;

export const MobileMissionActivitySchema = z.object({
  needsYou: z.array(MobileNeedsYouItemSchema).max(100),
  /** Pending permissions, for Always allow from the approval card (M17.4). */
  approvals: z.array(MobilePendingPermissionSchema).max(50).default([]),
});
export type MobileMissionActivity = z.infer<typeof MobileMissionActivitySchema>;

/** The pending permission behind an inbox approval, if mission control knows it. */
export function pendingPermissionFor(approvals: readonly MobilePendingPermission[], approvalId: string): MobilePendingPermission | null {
  return approvals.find((pending) => pending.approvalId === approvalId) ?? null;
}

/** The action button per blocked state. A Maybe is a guess and never acts (MC-7). */
export function needsYouAction(item: Pick<MobileNeedsYouItem, "kind">): "Allow" | "Answer" | "Move…" | "Sign in" | "Nudge" | "Open" | null {
  switch (item.kind) {
    case "permission": return "Allow";
    case "question": return "Answer";
    case "out_of_usage": return "Move…";
    case "auth": return "Sign in";
    case "stalled": return "Nudge";
    case "deadlock": return "Open";
    case "maybe_input": return null;
  }
}

/** "ux-pass · antigravity · Main": agent, harness and the computer's first word. */
export function needsYouMeta(item: Pick<MobileNeedsYouItem, "agentLabel" | "harness" | "computerName">): string {
  const computer = item.computerName.split(/[\s-]/)[0] || item.computerName;
  return [item.agentLabel, item.harness, computer].filter(Boolean).join(" · ");
}

/** The WS-4 inbox already carries questions and permissions; mission control adds the rest. */
export function missionOnlyNeedsYou(items: readonly MobileNeedsYouItem[]): MobileNeedsYouItem[] {
  return items.filter((item) => item.kind !== "question" && item.kind !== "permission");
}

export type NeedsYouCategory = "permissions" | "questions" | "usage" | "sign_in" | "stalled" | "maybe" | "other";

/** The filter a row belongs to, for inbox kinds (approval, race, wait_cycle, …) and mission kinds alike. */
export function needsYouCategory(kind: string): NeedsYouCategory {
  const base = kind.split(".").pop() ?? kind;
  if (base === "approval" || base === "permission") return "permissions";
  if (base === "question") return "questions";
  if (base === "out_of_usage") return "usage";
  if (base === "auth") return "sign_in";
  if (base === "stalled" || base === "deadlock" || base === "wait_cycle") return "stalled";
  if (base === "maybe_input") return "maybe";
  return "other";
}

const CATEGORY_LABEL: Record<Exclude<NeedsYouCategory, "other">, string> = {
  permissions: "Permissions",
  questions: "Questions",
  usage: "Usage",
  sign_in: "Sign-in",
  stalled: "Stalled",
  maybe: "Maybe",
};

/** "All N", then one chip per category present, in a fixed order. */
export function needsYouFilterChips(categories: readonly NeedsYouCategory[]): { id: "all" | NeedsYouCategory; label: string }[] {
  const present = new Set(categories);
  const chips = (Object.keys(CATEGORY_LABEL) as (keyof typeof CATEGORY_LABEL)[])
    .filter((category) => present.has(category))
    .map((category) => ({ id: category, label: CATEGORY_LABEL[category] }));
  return [{ id: "all", label: `All ${categories.length}` }, ...chips];
}
