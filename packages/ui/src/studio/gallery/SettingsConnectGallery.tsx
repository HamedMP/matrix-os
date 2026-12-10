import type { McpServerSummary } from "@matrix-os/contracts/public-api/mcp";
import { IntegrationMarketplace } from "../../integrations/IntegrationMarketplace.js";
import { McpApprovalsCard } from "../../mcp-settings/McpApprovalsCard.js";
import { McpServerStatus } from "../../mcp-settings/McpServerStatus.js";

/**
 * Figma 3g.4 / 3g.20 / 3g.19 with the data dev and QA can't provide (no Pipedream or MCP broker there): the same
 * components as Settings, fed sample apps, an expired connection and a failed server.
 */
const apps = [
  { id: "gmail", name: "Gmail", category: "google", authType: "oauth" as const },
  { id: "google_calendar", name: "Google Calendar", category: "google", authType: "oauth" as const },
  { id: "github", name: "GitHub", category: "developer", authType: "oauth" as const },
  { id: "linear", name: "Linear", category: "productivity", authType: "oauth" as const },
  { id: "slack", name: "Slack", category: "communication", authType: "oauth" as const },
  { id: "notion", name: "Notion", category: "productivity", authType: "oauth" as const },
  { id: "stripe", name: "Stripe", category: "finance", authType: "keys" as const },
];
const noop = () => undefined;

export function ConnectAppsGallery() {
  return <section aria-label="3g.4 Connect apps">
    <IntegrationMarketplace variant="studio" services={apps} connectedIds={["gmail", "github", "linear"]} onConnect={noop} />
  </section>;
}

export function ConnectionExpiredGallery() {
  return <section aria-label="3g.20 App connection expired">
    <IntegrationMarketplace variant="studio" services={apps} connectedIds={["gmail", "github", "linear"]} expiredIds={["github"]} onConnect={noop} />
  </section>;
}

const failed: McpServerSummary = { id: "postgres", name: "postgres", host: null, status: "unavailable", enabled: true, toolCount: null, reason: "unreachable" };
const healthy: McpServerSummary = { id: "context7", name: "Context7", host: "mcp.context7.com", status: "ready", enabled: true, toolCount: 2, reason: null };
const logs = { postgres: ["14:02:11 starting mcp-postgres (stdio)", "14:02:12 connect ECONNREFUSED 127.0.0.1:5432", "14:02:12 exited with code 1 · retry 3/3"] };
const approvals = { revision: 1, askWrites: true, autoReadOnly: true, coordinators: false };

export function McpServerFailedGallery() {
  return <section aria-label="3g.19 MCP server failed">
    <McpServerStatus coreToolCount={19} servers={[healthy, failed]} logs={logs} onRetry={async () => failed} />
    <McpApprovalsCard load={async () => approvals} save={async (body) => ({ ...approvals, ...body.changes, revision: body.baseRevision + 1 })} />
  </section>;
}
