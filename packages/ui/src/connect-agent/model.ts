import { TOKEN_SCOPE_BUNDLES, type ApiToken } from "@matrix-os/contracts/public-api";

export type AgentClient = "claude" | "codex" | "cursor" | "opencode" | "rest";
export const AGENT_CLIENTS: readonly { id: AgentClient; label: string }[] = [
  { id: "claude", label: "Claude Code" }, { id: "codex", label: "Codex" }, { id: "cursor", label: "Cursor" },
  { id: "opencode", label: "OpenCode" }, { id: "rest", label: "REST" },
];

/** Config to paste into an agent (22.1). `tokenHint` is the masked token or the one-time secret right after creation. */
export function agentConfigSnippet(client: AgentClient, tokenHint: string, platformUrl: string): string {
  const env = `{ "MATRIX_TOKEN": "${tokenHint}" }`;
  switch (client) {
    case "claude":
      return `$ claude mcp add matrix -- matrix mcp\n\n{\n  "mcpServers": { "matrix": {\n    "command": "matrix", "args": ["mcp"],\n    "env": ${env} } }\n}`;
    case "codex":
      return `# ~/.codex/config.toml\n[mcp_servers.matrix]\ncommand = "matrix"\nargs = ["mcp"]\nenv = { MATRIX_TOKEN = "${tokenHint}" }`;
    case "cursor":
      return `// .cursor/mcp.json\n{\n  "mcpServers": { "matrix": {\n    "command": "matrix", "args": ["mcp"],\n    "env": ${env} } }\n}`;
    case "opencode":
      return `// opencode.json\n{\n  "mcp": { "matrix": {\n    "type": "local", "command": ["matrix", "mcp"],\n    "environment": ${env} } }\n}`;
    case "rest":
      return `$ export MATRIX_TOKEN=${tokenHint}\n$ curl -s ${platformUrl}/api/tokens/exchange -H 'content-type: application/json' \\\n    -d "{\\"token\\": \\"$MATRIX_TOKEN\\"}"\n# then: POST <computer>/api/v1/<operation> with  Authorization: Bearer <accessToken>`;
  }
}

export function maskedToken(last4: string): string {
  return `mtx_live_····${last4}`;
}

const DAY = 86_400_000;
function ago(ms: number): string {
  const minutes = Math.round(ms / 60_000);
  if (minutes < 1) return "just now";
  if (minutes < 60) return `${minutes} min ago`;
  const hours = Math.round(minutes / 60);
  if (hours < 24) return `${hours} h ago`;
  return `${Math.round(hours / 24)} d ago`;
}

export function isTokenExpired(token: ApiToken, now: number): boolean {
  return Date.parse(token.expiresAt) <= now;
}

/** "<bundle> · <computers> · expires in N days · used <ago>", or "… · expired <date>" (K1). */
export function tokenRowDetail(token: ApiToken, now: number, computerLabel: (slot: string) => string = (slot) => slot): string {
  const bundle = token.bundle === "custom" ? `${token.scopes.length} scopes` : TOKEN_SCOPE_BUNDLES[token.bundle].title;
  const computers = token.computers === null ? "all computers" : token.computers.map(computerLabel).join(", ");
  const expires = Date.parse(token.expiresAt);
  if (expires <= now) {
    return `${bundle} · ${computers} · expired ${new Date(expires).toLocaleDateString("en-US", { month: "short", day: "numeric" })}`;
  }
  const days = Math.max(1, Math.ceil((expires - now) / DAY));
  const used = token.lastUsedAt ? ` · used ${ago(now - Date.parse(token.lastUsedAt))}` : " · never used";
  return `${bundle} · ${computers} · expires in ${days} day${days === 1 ? "" : "s"}${used}`;
}
