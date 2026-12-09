// swarm-stub: AskAboutContextSchema from WS-10 (`@matrix-os/contracts/ask-about`) and
// `useActiveContext()` from WS-3. The integrator swaps this type for the contract when it lands.
/** One piece of context the Matrix agent receives with the next message (18.4 chips). */
export interface AgentContextRef {
  /** `page`: a web page (browser use BJ-13); its id is the normalized URL, its label the host. */
  kind: "project" | "tab" | "computer" | "file" | "selection" | "app" | "page";
  /** Stable id inside its kind; bounded so a chip list can never grow a large payload. */
  id: string;
  label: string;
}

export const MAX_AGENT_CONTEXT_CHIPS = 8;
const MAX_LABEL = 80;
const MAX_ID = 256;
const MAX_PAGE_URL = 2_048;

/** The normalized page URL (http/https, no credentials, no fragment, bounded), or null. */
function normalizePageUrl(raw: string): string | null {
  if (raw.length > MAX_PAGE_URL) return null;
  let url: URL;
  try { url = new URL(raw); } catch (error: unknown) {
    if (error instanceof TypeError) return null;
    throw error;
  }
  if ((url.protocol !== "https:" && url.protocol !== "http:") || url.username || url.password) return null;
  url.hash = "";
  const normalized = url.toString();
  return normalized.length <= MAX_PAGE_URL ? normalized : null;
}

/** The current page as a rabbit context chip (`openMatrixAgent({ context: [pageContext(url)] })`), or null. */
export function pageContext(url: string): AgentContextRef | null {
  const id = normalizePageUrl(url);
  return id ? { kind: "page", id, label: new URL(id).host.slice(0, MAX_LABEL) } : null;
}

/** Dedupes by kind+id, trims labels, caps the list. */
export function normalizeAgentContext(refs: readonly AgentContextRef[] | undefined): AgentContextRef[] {
  const seen = new Set<string>();
  const out: AgentContextRef[] = [];
  for (const ref of refs ?? []) {
    const id = ref.kind === "page" ? normalizePageUrl(ref.id) ?? "" : ref.id.slice(0, MAX_ID);
    const label = ref.label.trim().slice(0, MAX_LABEL);
    const key = `${ref.kind}:${id}`;
    if (!id || !label || seen.has(key)) continue;
    seen.add(key);
    out.push({ kind: ref.kind, id, label });
    if (out.length >= MAX_AGENT_CONTEXT_CHIPS) break;
  }
  return out;
}

export function contextKey(ref: AgentContextRef): string {
  return `${ref.kind}:${ref.id}`;
}

/** One line naming the context the agent receives with a message; empty for none. */
export function formatContextPreamble(refs: readonly AgentContextRef[]): string {
  if (refs.length === 0) return "";
  // A page is named by its URL, so the agent can open it; other kinds by their label.
  return `Context: ${refs.map((ref) => `${ref.kind} ${ref.kind === "page" ? ref.id : ref.label}`).join(" · ")}`;
}

/** The chips that go with the next message: everything the owner did not remove. */
export function activeContext(context: readonly AgentContextRef[], dismissed: readonly string[]): AgentContextRef[] {
  if (dismissed.length === 0) return [...context];
  const removed = new Set(dismissed);
  return context.filter((ref) => !removed.has(contextKey(ref)));
}
