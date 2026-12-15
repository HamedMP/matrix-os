/** The sender envelope typed into another agent's pane (dependency-free, so renderers' tests can load it). */
function sanitizeTag(value: string): string {
  return value.replace(/[^A-Za-z0-9 _.:-]/g, "").slice(0, 80);
}

/** Herdr's `<hc from="t7 review">…</hc>` envelope, in Matrix's own tag. */
export function terminalAgentEnvelope(from: { tabId: string; name: string }, text: string, reach?: string): string {
  const reachAttribute = reach ? ` reach="${sanitizeTag(reach)}"` : "";
  return `<matrix from="${sanitizeTag(`${from.tabId} ${from.name}`)}"${reachAttribute}>${text}</matrix>`;
}

