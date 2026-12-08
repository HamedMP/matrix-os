"use client";

import { useRef, useState } from "react";
import type { McpServerSummary } from "@matrix-os/contracts/public-api/mcp";
import { canRetry, describeMcpServer, MCP_REASON_COPY, redactLogLines } from "./model";

const PRIMARY = "var(--text-primary, var(--foreground, #171717))";
const SECONDARY = "var(--text-secondary, var(--muted-foreground, #737373))";
const LINE = "var(--border-default, #e5e5e5)";
const DANGER = "var(--status-danger, #b42318)";
const OK = "var(--status-success, #027a48)";

export interface McpServerStatusProps {
  /** Matrix's own tools (Core MCP): `null` while Studio's API is off or unknown. */
  coreToolCount: number | null;
  /** Connected servers; `null` while loading. */
  servers: McpServerSummary[] | null;
  error?: string | null;
  /** Recent log lines per server id, when this device has them; always shown redacted. */
  logs?: Readonly<Record<string, readonly string[]>>;
  onRetry(serverId: string): Promise<McpServerSummary>;
}

function Dot({ color }: { color: string }) {
  return <span aria-hidden style={{ width: 8, height: 8, borderRadius: 999, background: color, flex: "none" }} />;
}

/** Spec 2773 A5 (Figma 12.1, 3g.19): Core MCP and every connected server, with a failure card and Retry. */
export function McpServerStatus({ coreToolCount, servers, error, logs, onRetry }: McpServerStatusProps) {
  // Each fresh list remounts the rows, so a retry result never outlives the list it came from.
  const [generation, setGeneration] = useState(0);
  const [seenServers, setSeenServers] = useState(servers);
  if (seenServers !== servers) { setSeenServers(servers); setGeneration((value) => value + 1); }
  return (
    <section aria-label="MCP status" style={{ display: "grid", gap: 12 }}>
      <div style={{ display: "flex", alignItems: "center", gap: 10, padding: 12, border: `1px solid ${LINE}`, borderRadius: 10 }}>
        <Dot color={coreToolCount === null ? SECONDARY : OK} />
        <div style={{ flex: 1 }}>
          <div style={{ color: PRIMARY, fontWeight: 600, fontSize: 14 }}>Matrix (Core MCP)</div>
          <div style={{ color: SECONDARY, fontSize: 12 }}>Chats, terminals, views and themes for any agent you connect.</div>
        </div>
        <span style={{ color: SECONDARY, fontSize: 12 }}>{coreToolCount === null ? "Unavailable" : `${coreToolCount} tools`}</span>
      </div>
      {error ? <p role="alert" style={{ color: DANGER, fontSize: 13, margin: 0 }}>{error}</p> : null}
      {servers === null && !error ? <p style={{ color: SECONDARY, fontSize: 13, margin: 0 }}>Loading servers…</p> : null}
      {servers?.map((server) => (
        <ServerRow key={`${generation}:${server.id}`} server={server} logs={logs?.[server.id]} onRetry={onRetry} />
      ))}
    </section>
  );
}

function ServerRow({ server: listed, logs, onRetry }: { server: McpServerSummary; logs?: readonly string[]; onRetry: McpServerStatusProps["onRetry"] }) {
  const [retried, setRetried] = useState<McpServerSummary | null>(null);
  const [retrying, setRetrying] = useState(false);
  const [retryError, setRetryError] = useState<string | null>(null);
  const running = useRef(false);
  const server = retried ?? listed;
  const view = describeMcpServer(server);
  const lines = redactLogLines(logs);

  async function retry() {
    if (running.current) return;
    running.current = true;
    setRetrying(true);
    setRetryError(null);
    try {
      setRetried(await onRetry(server.id));
    } catch (error: unknown) {
      console.warn("[mcp-status] retry failed", error instanceof Error ? error.name : "UnknownError");
      setRetryError("Retry didn't go through. Try again in a moment.");
    } finally {
      running.current = false;
      setRetrying(false);
    }
  }

  return (
    <div data-testid={`mcp-server-${server.id}`} style={{ padding: 12, border: `1px solid ${view.failed ? DANGER : LINE}`, borderRadius: 10, display: "grid", gap: 8 }}>
      <div style={{ display: "flex", alignItems: "center", gap: 10 }}>
        <Dot color={view.tone === "ok" ? OK : view.tone === "failed" ? DANGER : SECONDARY} />
        <div style={{ flex: 1, minWidth: 0 }}>
          <div style={{ color: PRIMARY, fontWeight: 600, fontSize: 14 }}>{server.name}</div>
          {server.host ? <div style={{ color: SECONDARY, fontSize: 12 }}>{server.host}</div> : null}
        </div>
        <span style={{ color: view.failed ? DANGER : SECONDARY, fontSize: 12 }}>{view.label}</span>
      </div>
      {view.failed ? (
        <FailureDetails server={server} lines={lines} retrying={retrying} retryError={retryError} onRetry={() => { void retry(); }} />
      ) : null}
    </div>
  );
}

function FailureDetails({ server, lines, retrying, retryError, onRetry }: {
  server: McpServerSummary; lines: string[]; retrying: boolean; retryError: string | null; onRetry(): void;
}) {
  return (
    <div role="group" aria-label={`${server.name} is unavailable`} style={{ display: "grid", gap: 8 }}>
      <p style={{ color: PRIMARY, fontSize: 13, margin: 0 }}>{MCP_REASON_COPY[server.reason ?? "unknown"]}</p>
      {lines.length > 0 ? (
        <pre aria-label="Recent log" style={{ margin: 0, padding: 8, fontSize: 11, maxHeight: 160, overflow: "auto", background: "var(--surface-sunken, #f5f5f5)", borderRadius: 6, color: SECONDARY, whiteSpace: "pre-wrap" }}>
          {lines.join("\n")}
        </pre>
      ) : null}
      {retryError ? <p role="alert" style={{ color: DANGER, fontSize: 12, margin: 0 }}>{retryError}</p> : null}
      {canRetry(server) ? (
        <div>
          <button type="button" onClick={onRetry} disabled={retrying}
            style={{ fontSize: 13, padding: "6px 12px", borderRadius: 8, border: `1px solid ${LINE}`, background: "transparent", color: PRIMARY, cursor: retrying ? "default" : "pointer" }}>
            {retrying ? "Retrying…" : "Retry"}
          </button>
        </div>
      ) : null}
    </div>
  );
}
