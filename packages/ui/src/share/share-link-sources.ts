/**
 * `ShareLinkSource` (spec 2789 R-27, interfaces.md): every workstream that makes share links
 * (WS-1 terminals, WS-5 chats, WS-6 templates, WS-9 previews and artifacts, WS-16 run pages,
 * WS-11 invite links) registers one source. Settings › Shared links merges them; a source that
 * fails marks only its own rows "Unavailable". Kinds with no registered source are absent, never faked.
 */
import type { ShareLink, ShareLinkKind } from "@matrix-os/contracts";
import { createRegistry } from "../studio/registry/create-registry.js";

export interface ShareLinkSource {
  id: string;
  kind: ShareLinkKind;
  /** Section label when the source is unavailable ("Chats", "Previews"). */
  label: string;
  flag?: string;
  /** Links the signed-in user created; bounded pages. */
  list(input: { cursor?: string; signal: AbortSignal }): Promise<{ links: ShareLink[]; nextCursor?: string }>;
  revoke(id: string): Promise<void>;
}

export const shareLinkSources = createRegistry<ShareLinkSource>("share-link-sources");
export const registerShareLinkSource = (source: ShareLinkSource) => shareLinkSources.register(source);
