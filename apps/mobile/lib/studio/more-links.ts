/**
 * More tab (M12.1 `3233:10181`) for this layer: Agents first, then apps, then
 * Settings. Entries whose Studio v2 screen has not landed open today's screen.
 */
export interface MoreLink {
  id: string;
  label: string;
  detail: string;
  href: string;
}

export interface MoreGroup {
  title: string;
  links: readonly MoreLink[];
}

export const MORE_GROUPS: readonly MoreGroup[] = [
  {
    title: "Agents",
    links: [
      { id: "agents", label: "Agents", detail: "Every agent and what it waits on", href: "/agents" },
      { id: "schedules", label: "Schedules", detail: "Routines that run on their own", href: "/agents/schedules" },
    ],
  },
  {
    title: "Apps",
    links: [
      { id: "store", label: "Store", detail: "Free apps for your computer", href: "/store" },
      { id: "chats", label: "Chats", detail: "Your conversations with Matrix", href: "/(drawer)" },
      { id: "apps", label: "Apps", detail: "Apps on your computer", href: "/apps" },
      { id: "files", label: "Files", detail: "Files on your computer", href: "/files" },
      { id: "terminal", label: "Terminal", detail: "Terminal tabs on your computer", href: "/terminal" },
    ],
  },
  {
    title: "Settings",
    links: [{ id: "settings", label: "Settings", detail: "Account, computers and notifications", href: "/(studio)/(tabs)/more/settings" }],
  },
];
