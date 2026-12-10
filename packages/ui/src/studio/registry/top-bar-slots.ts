import { createRegistry } from "./create-registry.js";

export type MatrixAgentState = "idle" | "working" | "needs-you" | "open";

export interface ActiveContext {
  computerId: string | null;
  projectId: string | null;
  tabId: string | null;
  /** The active tab's project on its computer (the right panel's identity), for actions outside the panel (L7.1 New folder). */
  project?: { id: string | null; slug: string } | null;
}

function sameProject(a: ActiveContext["project"], b: ActiveContext["project"]): boolean {
  return (a ?? null) === (b ?? null) || (!!a && !!b && a.id === b.id && a.slug === b.slug);
}

/**
 * `topBar.agentSlot` (R30, interfaces WS-3 ↔ WS-14 inversion): WS-14 registers the Matrix agent here.
 * Until it does, the titlebar shows no rabbit button.
 */
export interface TopBarAgent {
  id: string;
  flag?: string;
  /** WS-14 `matrixAgent.state`. */
  useState: () => MatrixAgentState;
  /** WS-14 `openMatrixAgent({ context })`. */
  open: (context: ActiveContext) => void;
}

export const topBarAgentSlot = createRegistry<TopBarAgent>("top-bar-agent");
export const registerTopBarAgent = (agent: TopBarAgent) => {
  if (topBarAgentSlot.list().length > 0) throw new Error("[studio:top-bar-agent] the agent slot already has an owner");
  return topBarAgentSlot.register(agent);
};

let activeContext: ActiveContext = { computerId: null, projectId: null, tabId: null };
/** Bounded: past 64 subscribers the oldest is dropped (a leaked subscriber must not grow this forever). */
const MAX_CONTEXT_LISTENERS = 64;
const contextListeners = new Set<() => void>();

/** Hosts publish the focused project, tab and computer; WS-14 reads it with `useActiveContext()`. */
export function setActiveContext(next: ActiveContext): void {
  if (next.computerId === activeContext.computerId && next.projectId === activeContext.projectId && next.tabId === activeContext.tabId
    && sameProject(next.project, activeContext.project)) return;
  activeContext = next;
  for (const listener of [...contextListeners]) listener();
}

export function getActiveContext(): ActiveContext {
  return activeContext;
}

export function subscribeActiveContext(listener: () => void): () => void {
  if (contextListeners.size >= MAX_CONTEXT_LISTENERS) {
    const oldest = contextListeners.values().next().value;
    if (oldest) contextListeners.delete(oldest);
    console.warn("[studio] active-context subscribers past the cap; dropped the oldest");
  }
  contextListeners.add(listener);
  return () => contextListeners.delete(listener);
}
