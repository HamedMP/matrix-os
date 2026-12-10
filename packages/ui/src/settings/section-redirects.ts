/**
 * Old Settings section ids and Figma pointer frames that land on a canonical
 * page (spec 2792 LC-11, LC-15). One hop only; an unknown id passes through.
 */
const REDIRECTS: Readonly<Record<string, string>> = {
  agent: "agents-providers",
  providers: "agents-providers",
  "3g.1": "agents-providers",
  "ai-usage": "usage",
  "3g.2": "usage",
  "11.1": "usage",
  services: "integrations",
  computers: "runtime",
  mcps: "mcp",
  "12.1": "mcp",
  "3g.5": "mcp",
  "21.1": "appearance",
  "3g.13": "appearance",
  "18.1": "voice",
  "24.5": "voice",
  "3g.15": "account",
  "3g.16": "billing",
  "3g.18": "system",
};

/** Deep links into a tab of an owner's page; the owner reads `tab` from its props. */
const TAB_LINKS: Readonly<Record<string, { page: string; tab: string }>> = {
  // Browser first-use prompt (Figma 84.8) and rabbit profile (84.10); WS-9 owns the page.
  "browser-agent-access": { page: "browser", tab: "agent-access" },
  // A paired computer's "Needs you" row (Figma 3g.8) opens its fixes (87.4); spec 2798 owns the page.
  "computer-diagnostics": { page: "add-computer", tab: "issues" },
};

export interface SettingsDeepLink {
  pageId: string;
  tab?: string;
}

export function resolveSettingsDeepLink(id: string): SettingsDeepLink {
  if (Object.hasOwn(TAB_LINKS, id)) {
    const link = TAB_LINKS[id]!;
    return { pageId: link.page, tab: link.tab };
  }
  return { pageId: Object.hasOwn(REDIRECTS, id) ? REDIRECTS[id]! : id };
}

export function resolveSettingsSectionId(id: string): string {
  return resolveSettingsDeepLink(id).pageId;
}
