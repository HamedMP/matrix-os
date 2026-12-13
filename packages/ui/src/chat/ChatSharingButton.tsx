import { useEffect, useRef, useState } from "react";
import { z } from "zod/v4";
import { ChatShareDialog } from "./ChatShareDialog.js";
import { useChatActionRequest } from "./chat-action-request.js";
import type { CollaborationApi } from "../collaboration/ChatCollaboratorsDialog.js";
import { LegacyLiveAccessButton } from "../collaboration/LegacyLiveAccessButton.js";
import { useTeamChatShare, type TeamChatShareHost } from "../collaboration/useTeamChatShare.js";

const PreviewSchema = z.object({
  title: z.string().max(240), revision: z.number().int().nonnegative(), fingerprint: z.string().regex(/^[a-f0-9]{64}$/),
  messages: z.array(z.object({ role: z.enum(["user", "assistant"]), text: z.string().max(96_000) })).max(200),
});
const SharesSchema = z.object({ shares: z.array(z.object({ id: z.uuid(), expiresAt: z.string().max(100) })).max(10) });
const CreatedSchema = z.object({ id: z.uuid(), token: z.string().regex(/^[a-f0-9]{64}$/) });

/**
 * Publishes a frozen, read-only snapshot of one Chat. An existing legacy standalone share
 * receives a management-only transition control. With `teamShare` enabled (spec 2789 §19,
 * ENG-767), Share… first offers the team share: WS-11's picker for a standalone Chat, or the
 * project's access for a project Chat, and keeps the snapshot when neither is available.
 */
export function ChatSharingButton({ api, chatId, copyText, handle, runtimeSlot, platformHost, legacyCollaboration, teamShare }: {
  api: { baseUrl: string; get(path: string): Promise<unknown>; post(path: string, body: unknown): Promise<unknown>; delete(path: string): Promise<unknown> };
  handle: string | null;
  runtimeSlot: string;
  platformHost: string;
  chatId: string;
  copyText: (value: string) => Promise<void>;
  legacyCollaboration?: {
    api: CollaborationApi;
    runtimeId: string | null;
    organizationId: string | null;
  };
  teamShare?: TeamChatShareHost;
}) {
  const [preview, setPreview] = useState<z.infer<typeof PreviewSchema> | null>(null);
  const [existing, setExisting] = useState<z.infer<typeof SharesSchema>["shares"]>([]);
  const [notice, setNotice] = useState("");
  const [pending, setPending] = useState(false);
  const [error, setError] = useState(false);
  const alive = useRef(true);
  useEffect(() => { alive.current = true; return () => { alive.current = false; }; }, []);
  const path = `/api/chats/${encodeURIComponent(chatId)}/shares`;
  const openSnapshot = async () => {
    setPending(true); setError(false); setNotice("");
    try {
      const [snapshot, links] = await Promise.all([api.get(`${path}/preview`), api.get(path)]);
      if (!alive.current) return;
      setPreview(PreviewSchema.parse(snapshot));
      setExisting(SharesSchema.parse(links).shares);
    } catch (failure: unknown) {
      console.warn("[chat-share] preview failed", failure instanceof Error ? failure.name : "UnknownError");
      if (alive.current) setError(true);
    } finally { if (alive.current) setPending(false); }
  };
  const close = () => { setPreview(null); };
  const team = useTeamChatShare(teamShare, chatId, () => { void openSnapshot(); });
  const busy = pending || team.pending;
  // Studio row menu Share… (L10.1) opens this chat and starts the same Share… as the button.
  useChatActionRequest(chatId, "share", () => { if (!preview && !busy && !team.open) team.start(); });
  return <div className="relative inline-flex shrink-0 items-center gap-2 text-xs">
    {error ? <span role="alert" className="absolute right-0 top-full z-50 mt-2 w-64 rounded-lg border bg-[var(--bg-surface,var(--background))] p-3 shadow-lg">Sharing unavailable. Try again.</span> : null}
    <button type="button" disabled={busy} aria-expanded={preview !== null || team.open}
      onClick={() => preview ? close() : team.open ? team.close() : team.start()}
      className="rounded-lg px-3 py-1.5 hover:bg-[var(--bg-hover)] disabled:opacity-50">{busy ? "Loading share…" : "Share"}</button>
    {team.element}
    {legacyCollaboration ? <LegacyLiveAccessButton api={legacyCollaboration.api}
      runtimeId={legacyCollaboration.runtimeId} organizationId={legacyCollaboration.organizationId}
      kind="chat" resourceId={chatId} resourceLabel="Chat" /> : null}
    {preview ? <ChatShareDialog confirmationKey={`${preview.fingerprint}:${preview.revision}`} notice={notice} title={preview.title} messages={preview.messages} existing={existing} copyText={copyText}
      onClose={close} revoke={async (id) => { await api.delete(`${path}/${encodeURIComponent(id)}`); }}
      createLink={async () => {
        const refresh = (latest: z.infer<typeof PreviewSchema>) => {
          if (alive.current) {
            setNotice("This Chat changed. Review the updated preview and confirm again.");
            setPreview(latest);
          }
          return null;
        };
        const latest = PreviewSchema.parse(await api.get(`${path}/preview`));
        if (!alive.current) return null;
        if (latest.fingerprint !== preview.fingerprint) return refresh(latest);
        let created: z.infer<typeof CreatedSchema>;
        try {
          created = CreatedSchema.parse(await api.post(path, { revision: latest.revision, fingerprint: latest.fingerprint, confirmed: true }));
        } catch (failure: unknown) {
          // A reply may commit between the preflight and the atomic create.
          const current = PreviewSchema.parse(await api.get(`${path}/preview`));
          if (current.fingerprint !== latest.fingerprint || current.revision !== latest.revision) return refresh(current);
          throw failure;
        }
        const url = handle && platformHost
          ? new URL(`/shared/chat/${encodeURIComponent(handle)}/${encodeURIComponent(runtimeSlot)}/${created.token}`, platformHost).href
          : new URL(`/api/share/chats/${created.token}`, api.baseUrl).href;
        return { id: created.id, url };
      }} /> : null}
  </div>;
}
