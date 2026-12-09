import type { MatrixClient } from "@matrix-os/client";
import { currentBearer } from "@/platform/client";
import { isGatewayPath, joinGatewayPath } from "@/platform/gateway-path";
import { listWorkspaces } from "./api";
import { applyFrame, EventsFrameSchema, factsKey, type TerminalFacts } from "./model";
import { useTerminals } from "./store";

/**
 * One live fact stream per computer: the gateway's `/ws/terminal/events` (spec 2706 layer 4).
 * Snapshot + events + attention keep every terminal's name, status and "done, not seen" up
 * to date; the workspace list adds revision and agent. Reconnects with backoff (max 30 s),
 * pings every 20 s, and sends `seen` when the person opens a terminal.
 */

const PING_MS = 20_000;
const BACKOFF_MAX_MS = 30_000;
const MAX_FRAME_CHARS = 8 * 1024 * 1024;
const LIST_DEBOUNCE_MS = 600;

interface Link {
  computer: string;
  socket: WebSocket | null;
  ping: ReturnType<typeof setInterval> | null;
  retry: ReturnType<typeof setTimeout> | null;
  listTimer: ReturnType<typeof setTimeout> | null;
  attempts: number;
  attentionSeen: boolean;
  refs: number;
  closed: boolean;
}

const links = new Map<string, Link>();
const bases = new Map<string, Promise<string>>();

/** Gateway base path for a computer, relative to this origin. The primary is served here. */
export function computerBase(client: MatrixClient, computer: string): Promise<string> {
  if (computer === "primary") return Promise.resolve("");
  let base = bases.get(computer);
  if (!base) {
    base = client.computers.get(computer).then((item) => {
      const path = (item as { gatewayPath?: string | null }).gatewayPath ?? "";
      // "/vm/<handle>" or "/vm/<handle>?runtime=<slot>"; every URL is built with joinGatewayPath.
      if (!path || !isGatewayPath(path)) throw new Error("computer has no gateway path");
      return path;
    });
    base.catch(() => bases.delete(computer));
    bases.set(computer, base);
  }
  return base;
}

function wsUrl(base: string, path: string, token: string): string {
  const url = new URL(base ? joinGatewayPath(base, path) : path, globalThis.location?.href);
  url.protocol = url.protocol === "https:" ? "wss:" : "ws:";
  url.searchParams.set("token", token);
  return url.toString();
}

async function refreshList(client: MatrixClient, computer: string): Promise<void> {
  try {
    const workspaces = await listWorkspaces(await computerBase(client, computer));
    useTerminals.getState().setFacts((all) => {
      let next = all;
      for (const workspace of workspaces) {
        for (const tab of workspace.tabs) {
          const key = factsKey(computer, workspace.id, tab.id);
          const current = all[key];
          const extra: Partial<TerminalFacts> = {
            revision: tab.revision,
            ...(tab.agent?.providerId ? { agent: tab.agent.providerId } : {}),
            ...(tab.order !== undefined ? { order: tab.order } : {}),
            ...(workspace.projectId ? { projectId: workspace.projectId } : {}),
          };
          if (!current) continue;
          if (current.revision === extra.revision && current.agent === extra.agent && current.order === extra.order && current.projectId === (extra.projectId ?? current.projectId)) continue;
          if (next === all) next = { ...all };
          next[key] = { ...current, ...extra, changedAt: current.changedAt ?? tab.updatedAt };
        }
      }
      return next;
    });
  } catch (error: unknown) {
    console.warn("[studio] terminal list refresh failed", error instanceof Error ? error.message : "unknown");
  }
}

function scheduleList(client: MatrixClient, link: Link): void {
  if (link.listTimer) clearTimeout(link.listTimer);
  link.listTimer = setTimeout(() => { link.listTimer = null; void refreshList(client, link.computer); }, LIST_DEBOUNCE_MS);
}

function connect(client: MatrixClient, link: Link): void {
  if (link.closed) return;
  useTerminals.getState().setLink(link.computer, "connecting");
  void (async () => {
    try {
      const [base, token] = await Promise.all([computerBase(client, link.computer), currentBearer()]);
      if (link.closed) return;
      const socket = new WebSocket(wsUrl(base, "/ws/terminal/events", token));
      link.socket = socket;
      socket.addEventListener("open", () => {
        link.attempts = 0;
        link.ping = setInterval(() => { if (socket.readyState === WebSocket.OPEN) socket.send(JSON.stringify({ type: "ping" })); }, PING_MS);
      });
      socket.addEventListener("message", ({ data }) => {
        if (typeof data !== "string" || data.length > MAX_FRAME_CHARS) return;
        let parsed;
        try { parsed = EventsFrameSchema.safeParse(JSON.parse(data)); }
        catch (error: unknown) { console.warn("[studio] terminal events frame unreadable", error instanceof Error ? error.name : "unknown"); return; }
        if (!parsed.success) return;
        const frame = parsed.data;
        if (frame.type === "error") { useTerminals.getState().setLink(link.computer, "error"); return; }
        if (frame.type === "shutdown") { socket.close(); return; }
        if (frame.type === "attention") link.attentionSeen = true;
        if (frame.type === "snapshot") useTerminals.getState().setLink(link.computer, "live");
        useTerminals.getState().setFacts((all) => applyFrame(all, link.computer, frame));
        if (frame.type === "snapshot" || (frame.type === "event" && (frame.event.kind === "created" || frame.event.kind === "title"))) scheduleList(client, link);
      });
      socket.addEventListener("close", () => {
        if (link.ping) clearInterval(link.ping);
        link.ping = null;
        link.socket = null;
        if (link.closed) return;
        useTerminals.getState().setLink(link.computer, "offline");
        const delay = Math.min(BACKOFF_MAX_MS, 500 * 2 ** link.attempts++);
        link.retry = setTimeout(() => connect(client, link), delay);
      });
    } catch (error: unknown) {
      console.warn("[studio] terminal events unavailable", link.computer, error instanceof Error ? error.message : "unknown");
      useTerminals.getState().setLink(link.computer, "offline");
      if (!link.closed) link.retry = setTimeout(() => connect(client, link), Math.min(BACKOFF_MAX_MS, 1000 * 2 ** link.attempts++));
    }
  })();
}

/** Starts (or shares) the fact stream of a computer. Returns a release function. */
export function followComputer(client: MatrixClient, computer: string): () => void {
  let link = links.get(computer);
  if (!link) {
    link = { computer, socket: null, ping: null, retry: null, listTimer: null, attempts: 0, attentionSeen: false, refs: 0, closed: false };
    links.set(computer, link);
    connect(client, link);
  }
  link.refs += 1;
  const held = link;
  return () => {
    held.refs -= 1;
    if (held.refs > 0) return;
    held.closed = true;
    if (held.retry) clearTimeout(held.retry);
    if (held.ping) clearInterval(held.ping);
    if (held.listTimer) clearTimeout(held.listTimer);
    held.socket?.close();
    links.delete(computer);
  };
}

/** Re-reads revisions now (before a rename). */
export function refreshNow(client: MatrixClient, computer: string): Promise<void> {
  return refreshList(client, computer);
}

/** The person opened this terminal: clears its Done mark on every device (spec 2706 "Seen"). */
export function markSeen(computer: string, workspaceId: string, tabId: string): void {
  const link = links.get(computer);
  if (!link?.attentionSeen || link.socket?.readyState !== WebSocket.OPEN) return;
  link.socket.send(JSON.stringify({ type: "seen", ref: { workspaceId, tabId } }));
}
