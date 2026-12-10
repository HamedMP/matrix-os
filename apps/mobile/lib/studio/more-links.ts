import { MORE_GROUP_COPY, type MoreLinkId } from "@matrix-os/contracts/mobile";

/**
 * More tab (M12.1 `3233:10181`) on Native: the shared groups, each row mapped
 * to its route. Entries whose Studio v2 screen has not landed open today's screen.
 */
export interface MoreLink {
  id: MoreLinkId;
  label: string;
  detail: string;
  href: string;
}

export interface MoreGroup {
  title: string;
  links: readonly MoreLink[];
}

const HREFS: Record<MoreLinkId, string> = {
  agents: "/agents",
  schedules: "/agents/schedules",
  shared: "/(studio)/shared",
  browser: "/browser-runs",
  academy: "/academy",
  store: "/store",
  chats: "/(drawer)",
  apps: "/apps",
  files: "/files",
  terminal: "/terminal",
  settings: "/(studio)/(tabs)/more/settings",
};

export const MORE_GROUPS: readonly MoreGroup[] = MORE_GROUP_COPY.map((group) => ({
  title: group.title,
  links: group.links.map((link) => ({ ...link, href: HREFS[link.id] })),
}));
