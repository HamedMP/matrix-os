import { FREE_PLAN_COPY } from "./free-plan-copy.js";

/**
 * M12.1 More (`3233:10181`) and M12.2 Settings home (`3233:10423`): the rows
 * both Native and Web Mobile show, in order. Each surface maps a row id to its
 * own screen or route; labels and order live here so they cannot drift.
 */
export type MoreLinkId = "agents" | "schedules" | "shared" | "browser" | "store" | "apps" | "files" | "chats" | "settings";

export interface MoreLinkCopy {
  id: MoreLinkId;
  label: string;
  detail: string;
}

export interface MoreGroupCopy {
  title: string;
  links: readonly MoreLinkCopy[];
}

/**
 * Figma M12.1 order. Phase 1 adaptations: Team opens what is shared with you on a
 * phone (ENG-767 §19); Browser runs stays (a Phase 1 journey); Mail and Calendar
 * (Phase 2) and Help and feedback (no destination yet) are left out. Keep Chats
 * here until Studio can reopen an existing conversation from its own screen.
 */
export const MORE_GROUP_COPY: readonly MoreGroupCopy[] = [
  {
    title: "",
    links: [
      { id: "agents", label: "Agents", detail: "Every agent and what it waits on" },
      { id: "schedules", label: "Schedules", detail: "Routines that run on their own" },
      { id: "shared", label: "Team", detail: "Folders, chats and terminals shared with you" },
      { id: "browser", label: "Browser runs", detail: "What your agents do on the web" },
    ],
  },
  {
    title: "Apps",
    links: [
      { id: "store", label: "Matrix Store", detail: "Free apps for your computer" },
      { id: "files", label: "Files", detail: "Files on your computer" },
      { id: "apps", label: "My apps", detail: "Apps on your computer" },
      { id: "chats", label: "Chats", detail: "Your existing conversations" },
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
