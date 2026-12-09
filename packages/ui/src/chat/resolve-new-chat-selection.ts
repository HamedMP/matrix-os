import type { CanonicalProviderCatalog, ChatDefaults, ChatDefaultSelection } from "@matrix-os/contracts";
import {
  canonicalComposerSelectionIsRunnable, completeCanonicalComposerSelection, type CanonicalComposerSelection,
} from "../canonical-composer-selection.js";

export const PROJECT_DEFAULT_UNAVAILABLE = "This project's default model isn't available right now.";
export const NEW_CHAT_DEFAULT_UNAVAILABLE = "Your default model isn't available right now.";

export type NewChatSelectionSource = "project" | "new-chat" | "device";

export interface ResolvedNewChatSelection {
  /** Null when nothing below can run: the host keeps its own first-runnable fallback. */
  selection: CanonicalComposerSelection | null;
  source: NewChatSelectionSource | null;
  /** The first owner default that could not run, with a sentence the UI may show. */
  skipped?: { source: "project" | "new-chat"; reason: string };
}

/**
 * The selection a new Chat starts from (WS-5, D61): the project's default for a draft in a project, then the owner's
 * New chats default, then this device's last choice. A candidate is used only if the Provider V3 catalog can run it
 * now; defaults are stored without catalog validation. Existing Chats never call this: they keep their saved selection.
 */
export function resolveNewChatSelection(input: {
  catalog: CanonicalProviderCatalog;
  defaults: ChatDefaults | null;
  projectId?: string | null;
  deviceLast: ChatDefaultSelection | null | undefined;
}): ResolvedNewChatSelection {
  const { catalog, defaults, projectId, deviceLast } = input;
  const project = projectId && defaults && Object.hasOwn(defaults.projects, projectId) ? defaults.projects[projectId]!.selection : null;
  const candidates: Array<[NewChatSelectionSource, ChatDefaultSelection | null | undefined]> = [
    ["project", project], ["new-chat", defaults?.newChat], ["device", deviceLast],
  ];
  let skipped: ResolvedNewChatSelection["skipped"];
  for (const [source, stored] of candidates) {
    if (!stored) continue;
    const selection = completeCanonicalComposerSelection(catalog, stored);
    if (selection && canonicalComposerSelectionIsRunnable(catalog, selection)
      && catalog.instances.some((instance) => instance.id === selection.instanceId && instance.supports.rootChat)) {
      return { selection, source, ...(skipped ? { skipped } : {}) };
    }
    if (!skipped && source !== "device") {
      skipped = { source, reason: source === "project" ? PROJECT_DEFAULT_UNAVAILABLE : NEW_CHAT_DEFAULT_UNAVAILABLE };
    }
  }
  return { selection: null, source: null, ...(skipped ? { skipped } : {}) };
}
