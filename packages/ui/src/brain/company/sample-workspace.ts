// swarm-stub: WS-7 Company Brain home and WS-13 connector health (Figma 74, Northwind example).
export const companyPages = ["company-home", "company-ask", "company-sources", "company-endpoint", "company-health"] as const;
export type CompanyPage = typeof companyPages[number];
export function isCompanyPage(view: string): view is CompanyPage {
  return companyPages.some(page => page === view);
}
export const pageNames: Record<CompanyPage, string> = {
  "company-home": "Home", "company-ask": "Ask Northwind", "company-sources": "Sources",
  "company-endpoint": "MCP endpoint", "company-health": "Connectors & health",
};
export interface SampleConnector {
  id: string; name: string; reads: string; count: number; freshness: string;
  status: string; permissions: string; errors: number; owner: string | null;
}
export const sampleConnectors: readonly SampleConnector[] = [
  { id: "slack", name: "Slack", reads: "Only messages sent to Matrix", count: 3912, freshness: "Live", status: "Healthy", permissions: "Synced", errors: 0, owner: "Omar Haddad" },
  { id: "googledrive", name: "Google Drive", reads: "Shared drives: Product, Sales, Ops", count: 84200, freshness: "12 min ago", status: "Paused", permissions: "Failed 2 h ago", errors: 38, owner: "Priya Nair" },
  { id: "notion", name: "Notion", reads: "Wiki, Support, Finance spaces", count: 6431, freshness: "Live", status: "Healthy", permissions: "Synced", errors: 0, owner: "Theo Ruiz" },
  { id: "linear", name: "Linear", reads: "All teams, issues and docs", count: 22018, freshness: "Live", status: "Healthy", permissions: "Synced", errors: 0, owner: "Dana Kim" },
  { id: "github", name: "GitHub", reads: "12 repos: READMEs, PRs, issues", count: 310000, freshness: "4 min ago", status: "Syncing 62%", permissions: "Synced", errors: 2, owner: "Dana Kim" },
  { id: "hubspot", name: "HubSpot", reads: "Companies, deals, notes", count: 41900, freshness: "2 days ago", status: "Stale", permissions: "Token ends in 3 days", errors: 0, owner: null },
  { id: "gmail", name: "Gmail", reads: "Support and sales shared inboxes", count: 812000, freshness: "Live", status: "Healthy", permissions: "Synced", errors: 0, owner: "Omar Haddad" },
];
