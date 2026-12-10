import type { McpServerSummary } from "@matrix-os/contracts/public-api/mcp";

/**
 * One outage, one voice across the MCP page (lead 3g.19): "<thing> are unavailable right now." and one Retry label
 * (Figma's failed-server card). Agent-facing tool text keeps contracts' CUSTOM_MCP_UNAVAILABLE_MESSAGE.
 */
export const MCP_SERVERS_UNAVAILABLE_COPY = "MCP servers are unavailable right now.";
export const MCP_CONNECTED_SERVERS_UNAVAILABLE_COPY = "Connected servers are unavailable right now.";
export const MCP_RETRY_LABEL = "Retry";

const MAX_LOG_LINES = 20;
const MAX_LOG_LINE = 200;

/** Log text is shown only after removing keys, bearer tokens and home paths (spec 2773 A5). */
export function redactLogLine(line: string): string {
  return line
    .replace(/[\p{Cc}\p{Cf}]/gu, " ")
    .replace(/\b(?:sk|pk|rk|mtx|ghp|gho|xox[abp])[-_][A-Za-z0-9_-]{6,}/g, "[key]")
    .replace(/\b(Bearer|Basic|token|api[_-]?key|password|secret)(\s*[:=]\s*|\s+)\S+/gi, "$1$2[hidden]")
    .replace(/(?:\/home|\/Users|\/root)\/[^\s"'`]*/g, "[path]")
    .replace(/[A-Za-z]:\\Users\\[^\s"'`]*/g, "[path]")
    .slice(0, MAX_LOG_LINE);
}

export function redactLogLines(lines: readonly string[] | undefined): string[] {
  return (lines ?? []).slice(-MAX_LOG_LINES).map(redactLogLine);
}

export type McpServerTone = "ok" | "pending" | "failed" | "off";

/** One line per server. An unknown tool count reads "unavailable" or "checking", never "0 tools". */
export function describeMcpServer(server: McpServerSummary): { label: string; tone: McpServerTone; failed: boolean } {
  if (!server.enabled || server.status === "disabled") return { label: "Off", tone: "off", failed: false };
  if (server.status === "pending") return { label: "Checking…", tone: "pending", failed: false };
  if (server.status === "ready" && server.toolCount !== null) {
    return { label: `${server.toolCount} ${server.toolCount === 1 ? "tool" : "tools"}`, tone: "ok", failed: false };
  }
  if (server.status === "auth_required") return { label: "Sign-in expired", tone: "failed", failed: true };
  return { label: "Unavailable", tone: "failed", failed: true };
}

export const MCP_REASON_COPY: Record<NonNullable<McpServerSummary["reason"]>, string> = {
  auth_expired: "Its sign-in expired. Reconnect it in MCP servers to use its tools again.",
  unreachable: "Matrix couldn't reach it. Check that the server is running, then retry.",
  too_many_tools: "It offers more tools than Matrix accepts.",
  conflict: "It changed while Matrix was checking it. Retry.",
  managed_elsewhere: "It's managed by a preset or your organization. Change it there.",
  unknown: "Something went wrong while connecting to it.",
};

export function canRetry(server: McpServerSummary): boolean {
  return server.reason === null || server.reason === "unreachable" || server.reason === "conflict" || server.reason === "unknown";
}
