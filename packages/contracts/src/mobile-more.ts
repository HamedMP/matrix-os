import { FREE_PLAN_COPY } from "./free-plan-copy.js";

/**
 * M12.1 More (`3233:10181`) and M12.2 Settings home (`3233:10423`): the rows
 * both Native and Web Mobile show, in order. Each surface maps a row id to its
 * own screen or route; labels and order live here so they cannot drift.
 */
export type MoreLinkId = "agents" | "schedules" | "shared" | "browser" | "store" | "academy" | "chats" | "apps" | "files" | "terminal" | "settings";

export interface MoreLinkCopy {
  id: MoreLinkId;
  label: string;
  detail: string;
}

export interface MoreGroupCopy {
  title: string;
  links: readonly MoreLinkCopy[];
}

export const MORE_GROUP_COPY: readonly MoreGroupCopy[] = [
  {
    title: "Agents",
    links: [
      { id: "agents", label: "Agents", detail: "Every agent and what it waits on" },
      { id: "schedules", label: "Schedules", detail: "Routines that run on their own" },
      // ENG-767 §19: Figma's M12.1 has Team here; on phones that is what people share with you.
      { id: "shared", label: "Shared with me", detail: "Folders, chats and terminals people share with you" },
      { id: "browser", label: "Browser runs", detail: "What your agents do on the web" },
    ],
  },
  {
    title: "Apps",
    links: [
      { id: "store", label: "Store", detail: "Free apps for your computer" },
      { id: "academy", label: "Academy", detail: "Short lessons from your own history" },
      { id: "chats", label: "Chats", detail: "Your conversations with Matrix" },
      { id: "apps", label: "Apps", detail: "Apps on your computer" },
      { id: "files", label: "Files", detail: "Files on your computer" },
      { id: "terminal", label: "Terminal", detail: "Terminal tabs on your computer" },
    ],
  },
  {
    title: "You",
    links: [{ id: "settings", label: "Settings", detail: "Account, computers and notifications" }],
  },
];

/** The More groups a surface can open: rows it has no screen for are left out, and so are groups left empty. */
export function moreGroupsFor(available: ReadonlySet<MoreLinkId>): MoreGroupCopy[] {
  return MORE_GROUP_COPY
    .map((group) => ({ ...group, links: group.links.filter((link) => available.has(link.id)) }))
    .filter((group) => group.links.length > 0);
}

const PLAN_NAMES: Record<string, string> = {
  matrix_free: FREE_PLAN_COPY.planName,
  matrix_starter: "Starter",
  matrix_builder: "Builder",
  matrix_max: "Max",
  internal: "Internal",
};

/** The plan's display name (M12.2 Billing value, profile card); an unknown slug is shown as sent. */
export function billingPlanName(planSlug: string): string {
  return PLAN_NAMES[planSlug] ?? planSlug;
}

export type SettingsRowId = "computers" | "providers" | "rabbits" | "notifications" | "appearance" | "identity" | "billing" | "account";

/** M12.2 cards, top to bottom (the profile card sits above them). */
export const SETTINGS_HOME_ROWS: readonly (readonly { id: SettingsRowId; label: string }[])[] = [
  [
    { id: "computers", label: "Computers" },
    { id: "providers", label: "Agents and providers" },
    { id: "rabbits", label: "Rabbits and approvals" },
  ],
  [
    { id: "notifications", label: "Notifications" },
    { id: "appearance", label: "Appearance" },
    { id: "identity", label: "Identity and personality" },
  ],
  [
    { id: "billing", label: "Billing" },
    { id: "account", label: "Account" },
  ],
];

/** Two initials for the profile card: first and last word, or the first two letters of one word. */
export function profileInitials(name: string): string {
  const parts = name.trim().split(/\s+/).filter(Boolean);
  const letters = parts.length > 1 ? `${parts[0]![0]}${parts[parts.length - 1]![0]}` : (parts[0] ?? "").slice(0, 2);
  return letters.toUpperCase() || "?";
}

/** "hamed@finna.ai · Free plan", leaving out what is unknown. */
export function profileDetail(email: string | null, plan: string | null): string {
  return [email, plan ? `${plan} plan` : null].filter(Boolean).join(" · ");
}
