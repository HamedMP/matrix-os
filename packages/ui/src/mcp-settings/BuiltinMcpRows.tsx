"use client";

import { useRef, useState } from "react";
import { codingAgentArtworkSrc } from "../coding-agent-artwork.js";
import { Pill } from "../studio/primitives/Pill.js";
import { Switch } from "../studio/primitives/Switch.js";

/** A built-in Matrix MCP server on the selected computer (WS-2 `GET /api/studio/mcp/builtins`, Figma 3g.19). */
export interface McpBuiltin {
  id: string;
  name: string;
  description: string;
  enabled: boolean;
  /** Null while unavailable. */
  toolCount: number | null;
  status: "ready" | "disabled" | "unavailable";
}

export interface McpBuiltinsControl {
  items: readonly McpBuiltin[];
  /** Idempotent set for the selected computer; resolves with the saved server. */
  onToggle(serverId: string, enabled: boolean): Promise<McpBuiltin>;
}

/** The built-in rows of the Matrix MCP card, each with an on/off switch. A failed set rolls back and says so. */
export function BuiltinMcpRows({ items, onToggle }: McpBuiltinsControl) {
  // Saved results belong to the list they came from: a fresh list clears them.
  const [saved, setSaved] = useState<Record<string, McpBuiltin>>({});
  const [pending, setPending] = useState<Record<string, boolean>>({});
  const [failed, setFailed] = useState(false);
  const [seenItems, setSeenItems] = useState(items);
  if (seenItems !== items) { setSeenItems(items); setSaved({}); setPending({}); setFailed(false); }
  const running = useRef(new Set<string>());

  async function toggle(server: McpBuiltin, enabled: boolean) {
    if (running.current.has(server.id)) return;
    running.current.add(server.id);
    setFailed(false);
    setPending((previous) => ({ ...previous, [server.id]: enabled }));
    try {
      const next = await onToggle(server.id, enabled);
      setSaved((previous) => ({ ...previous, [server.id]: next }));
    } catch (failure: unknown) {
      console.warn("[mcp-builtins] toggle failed", failure instanceof Error ? failure.name : "UnknownError");
      setFailed(true);
    } finally {
      running.current.delete(server.id);
      setPending(({ [server.id]: _done, ...rest }) => rest);
    }
  }

  return (
    <>
      {items.map((listed) => {
        const server = saved[listed.id] ?? listed;
        const unavailable = server.status === "unavailable";
        const checked = pending[server.id] ?? server.enabled;
        return (
          <div key={server.id} className="mx-mcp__row" data-testid={`mcp-builtin-${server.id}`}>
            <span className="mx-mcp__mark" aria-hidden><img alt="" src={codingAgentArtworkSrc("/matrix-logo.svg")} /></span>
            <div className="mx-mcp__text">
              <span className="mx-mcp__name">{server.name} <code>built-in</code></span>
              <small>{server.description}{server.toolCount === null ? null : <> · <span>{server.toolCount} tools</span></>}</small>
            </div>
            {unavailable ? <Pill tone="neutral">Unavailable</Pill> : null}
            <Switch label={server.name} checked={checked} disabled={unavailable || server.id in pending}
              onCheckedChange={(on) => { void toggle(server, on); }} />
          </div>
        );
      })}
      {failed ? <p role="alert" className="mx-mcp__note mx-mcp__note--error">Couldn't save. Try again.</p> : null}
    </>
  );
}
