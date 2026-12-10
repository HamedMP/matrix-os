"use client";

import { useRef, useState } from "react";
import { Copy, Pencil, Power, RotateCw, XCircle } from "lucide-react";
import type { McpServerSummary } from "@matrix-os/contracts/public-api/mcp";
import { canRetry, describeMcpServer, MCP_CONNECTED_SERVERS_UNAVAILABLE_COPY, MCP_REASON_COPY, MCP_RETRY_LABEL, redactLogLines } from "./model";
import { codingAgentArtworkSrc } from "../coding-agent-artwork.js";
import { Button } from "../Button.js";
import { Pill } from "../studio/primitives/Pill.js";
import { BuiltinMcpRows, type McpBuiltinsControl } from "./BuiltinMcpRows";

export interface McpServerStatusProps {
  /** Matrix's own tools (Core MCP): `null` while Studio's API is off or unknown. */
  coreToolCount: number | null;
  /** Connected servers; `null` while loading. */
  servers: McpServerSummary[] | null;
  error?: string | null;
  /** Recent log lines per server id, when this device has them; always shown redacted. */
  logs?: Readonly<Record<string, readonly string[]>>;
  onRetry(serverId: string): Promise<McpServerSummary>;
  /** Figma 3g.19 failure-card actions, shown only when the host can do them. */
  onEditConfig?(serverId: string): void;
  /** Resolves once the server is off (the host refreshes the list); a rejection shows an error on the card. */
  onTurnOff?(serverId: string): Promise<void>;
  /** The built-in servers with their switches (WS-2); without it the card shows matrix-core alone. */
  builtins?: McpBuiltinsControl;
}

/** A log line that reports the failure (shown in red in the failure card). */
const ERROR_LINE = /\b(error|errno|econn\w*|refused|denied|fatal|timed? ?out)\b/i;

/**
 * Spec 2773 A5 (Figma 12.1, 3g.19): Core MCP and every connected server. Healthy servers are rows of the Matrix MCP
 * card; a failed server is its own card below it with the reason, its redacted log and Retry.
 */
export function McpServerStatus({ coreToolCount, servers, error, logs, onRetry, onEditConfig, onTurnOff, builtins }: McpServerStatusProps) {
  // Retry results belong to the list they came from: a fresh list clears them.
  const [retried, setRetried] = useState<Record<string, McpServerSummary>>({});
  const [retrying, setRetrying] = useState<Record<string, true>>({});
  const [retryErrors, setRetryErrors] = useState<Record<string, string>>({});
  const [seenServers, setSeenServers] = useState(servers);
  if (seenServers !== servers) { setSeenServers(servers); setRetried({}); setRetryErrors({}); }
  const running = useRef(new Set<string>());

  async function retry(id: string) {
    if (running.current.has(id)) return;
    running.current.add(id);
    setRetrying((previous) => ({ ...previous, [id]: true }));
    setRetryErrors(({ [id]: _cleared, ...rest }) => rest);
    try {
      const next = await onRetry(id);
      setRetried((previous) => ({ ...previous, [id]: next }));
    } catch (failure: unknown) {
      console.warn("[mcp-status] retry failed", failure instanceof Error ? failure.name : "UnknownError");
      setRetryErrors((previous) => ({ ...previous, [id]: "Retry didn't go through. Try again in a moment." }));
    } finally {
      running.current.delete(id);
      setRetrying(({ [id]: _done, ...rest }) => rest);
    }
  }

  const effective = (servers ?? []).map((server) => retried[server.id] ?? server);
  const healthy = effective.filter((server) => !describeMcpServer(server).failed);
  const failed = effective.filter((server) => describeMcpServer(server).failed);
  return (
    <>
    <section aria-label="Matrix MCP" className="mx-mcp">
      <header className="mx-mcp__head">
        <h3>Matrix MCP</h3>
        <p>Built-in tools · available to every harness.</p>
      </header>
      <div className="mx-settings-card mx-mcp__card">
        {builtins ? <BuiltinMcpRows {...builtins} /> : <div className="mx-mcp__row">
          <span className="mx-mcp__mark" aria-hidden><img alt="" src={codingAgentArtworkSrc("/matrix-logo.svg")} /></span>
          <div className="mx-mcp__text">
            <span className="mx-mcp__name">matrix-core <code>built-in</code></span>
            <small>Chats, terminals, views and themes{coreToolCount === null ? null : <> · <span>{coreToolCount} tools</span></>}</small>
          </div>
          <Pill tone={coreToolCount === null ? "neutral" : "done"}>{coreToolCount === null ? "Unavailable" : "Running"}</Pill>
        </div>}
        {/* The list below is connected servers; failing to read it says nothing about Core MCP. */}
        {error ? <p role="status" className="mx-mcp__note">{MCP_CONNECTED_SERVERS_UNAVAILABLE_COPY}</p> : null}
        {servers === null && !error ? <p className="mx-mcp__note">Loading connected servers…</p> : null}
        {healthy.map((server) => <ServerRow key={server.id} server={server} />)}
      </div>
    </section>
      {failed.map((server) => (
        <FailureCard key={server.id} server={server} lines={redactLogLines(logs?.[server.id])} retrying={retrying[server.id] === true}
          retryError={retryErrors[server.id] ?? null} onRetry={() => { void retry(server.id); }}
          onEditConfig={onEditConfig ? () => onEditConfig(server.id) : undefined}
          onTurnOff={onTurnOff ? () => onTurnOff(server.id) : undefined} />
      ))}
    </>
  );
}

function ServerRow({ server }: { server: McpServerSummary }) {
  const view = describeMcpServer(server);
  return (
    <div data-testid={`mcp-server-${server.id}`} className="mx-mcp__server">
      <div className="mx-mcp__row">
        <span className="mx-mcp__dot" data-tone={view.tone} aria-hidden />
        <div className="mx-mcp__text">
          <span className="mx-mcp__name">{server.name}</span>
          {server.host ? <small>{server.host}</small> : null}
        </div>
        <span className="mx-mcp__label">{view.label}</span>
      </div>
    </div>
  );
}

/** Figma 3g.19 failed server: its own red-bordered card. */
function FailureCard({ server, lines, retrying, retryError, onRetry, onEditConfig, onTurnOff }: {
  server: McpServerSummary; lines: string[]; retrying: boolean; retryError: string | null; onRetry(): void;
  onEditConfig?: () => void; onTurnOff?: () => Promise<void>;
}) {
  const [copied, setCopied] = useState(false);
  const [turningOff, setTurningOff] = useState(false);
  const [turnOffFailed, setTurnOffFailed] = useState(false);
  const turnOff = async () => {
    if (!onTurnOff) return;
    setTurningOff(true);
    setTurnOffFailed(false);
    try {
      await onTurnOff();
    } catch (failure: unknown) {
      console.warn("[mcp-status] turn off failed", failure instanceof Error ? failure.name : "UnknownError");
      setTurnOffFailed(true);
    } finally {
      setTurningOff(false);
    }
  };
  const copy = async () => {
    try {
      await navigator.clipboard.writeText(lines.join("\n"));
      setCopied(true);
    } catch (failure: unknown) {
      console.warn("[mcp-status] copy log failed", failure instanceof Error ? failure.name : "UnknownError");
    }
  };
  // A server that crashed or can't be reached "stopped" (Failed); others keep their own state (e.g. Sign-in expired).
  const label = describeMcpServer(server).label;
  const stopped = label === "Unavailable";
  // WS-2 diagnostics (includeDiagnostics: true): optional, absent from older gateways.
  const { attempts } = server;
  const tries = typeof attempts === "number" && attempts > 0 ? ` after ${attempts} ${attempts === 1 ? "try" : "tries"}` : "";
  const title = stopped ? `${server.name} stopped${tries}` : `${server.name} · ${label}`;
  return (
    <section aria-label={title} data-testid={`mcp-server-${server.id}`} className="mx-mcp-failure">
      <header className="mx-mcp-failure__head">
        <XCircle className="mx-mcp-failure__icon" aria-hidden size={16} strokeWidth={2} />
        <strong>{stopped ? title : server.name}</strong>
        <Pill tone={stopped ? "failed" : "needs-you"}>{stopped ? "Failed" : label}</Pill>
      </header>
      <p className="mx-mcp-failure__reason">{MCP_REASON_COPY[server.reason ?? "unknown"]}</p>
      {lines.length > 0 ? (
        <pre aria-label="Recent log" className="mx-mcp-failure__log">
          {lines.map((line, index) => (
            <span key={index} className={ERROR_LINE.test(line) ? "mx-mcp-failure__log-error" : undefined}>{line}{"\n"}</span>
          ))}
        </pre>
      ) : null}
      {retryError ? <p role="alert" className="mx-mcp-failure__error">{retryError}</p> : null}
      {turnOffFailed ? <p role="alert" className="mx-mcp-failure__error">Couldn't turn it off. Try again.</p> : null}
      <div className="mx-mcp-failure__actions">
        {canRetry(server) ? (
          <Button tone="studio" variant="primary" size="sm" onClick={onRetry} disabled={retrying} aria-label={MCP_RETRY_LABEL}>
            <RotateCw aria-hidden />{retrying ? "Retrying…" : MCP_RETRY_LABEL}
          </Button>
        ) : null}
        {onEditConfig ? <Button tone="studio" variant="outline" size="sm" onClick={onEditConfig}><Pencil aria-hidden />Edit config</Button> : null}
        {lines.length > 0 ? (
          <Button tone="studio" variant="ghost" size="sm" onClick={() => { void copy(); }} aria-label="Copy log">
            <Copy aria-hidden />{copied ? "Copied" : "Copy log"}
          </Button>
        ) : null}
        {onTurnOff ? (
          <Button tone="studio" variant="ghost" size="sm" className="mx-mcp-failure__off" disabled={turningOff}
            onClick={() => { void turnOff(); }}><Power aria-hidden />Turn off</Button>
        ) : null}
      </div>
    </section>
  );
}
