import { createRegistry } from "./create-registry.js";

export type MatrixAgentState = "idle" | "working" | "needs-you" | "open";

export interface ActiveContext {
  computerId: string | null;
  projectId: string | null;
  tabId: string | null;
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
const contextListeners = new Set<() => void>();

/** Hosts publish the focused project, tab and computer; WS-14 reads it with `useActiveContext()`. */
export function setActiveContext(next: ActiveContext): void {
  if (next.computerId === activeContext.computerId && next.projectId === activeContext.projectId && next.tabId === activeContext.tabId) return;
  activeContext = next;
  for (const listener of [...contextListeners]) listener();
}

export function getActiveContext(): ActiveContext {
  return activeContext;
}

export function subscribeActiveContext(listener: () => void): () => void {
  contextListeners.add(listener);
  return () => contextListeners.delete(listener);
}
