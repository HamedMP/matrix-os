import { useCallback, useEffect, useState } from "react";
import type { CanonicalChatResourceReference, ChatContextSnapshot } from "@matrix-os/contracts";
import { Button } from "../Button.js";
import { Dialog } from "../Dialog.js";
import type { ChatAgentClient } from "./client.js";
import { chatAgentButtonClass, chatAgentMutedStyle, chatAgentSurfaceStyle } from "./theme.js";

export function useChatMentionPermission(
  scope: string,
  resources: CanonicalChatResourceReference[],
  permissionMode: string,
  requestIdentity?: string | number,
  client?: ChatAgentClient,
) {
  const agent = resources.find((resource) => resource.kind === "agent");
  const agentId = agent?.id;
  // Hosts keep requestIdentity stable while typing and rotate it when replacing a draft.
  const key = JSON.stringify([scope, agentId, agent?.revision, requestIdentity, permissionMode]);
  const [confirmation, setConfirmation] = useState<{ key: string; client?: ChatAgentClient; allowed: boolean } | null>(null);
  // A switch away and back must never restore the previous owner's choice.
  const current = confirmation?.key === key && confirmation.client === client ? confirmation : null;
  if (confirmation && !current) setConfirmation(null);
  const confirmed = current?.allowed === true;
  return {
    confirmed,
    declined: current?.allowed === false,
    permissionMode: agentId && confirmed ? "full_access" : permissionMode,
    confirm: useCallback((allowed: boolean) => setConfirmation({ key, client, allowed }), [key, client]),
    reset: useCallback(() => setConfirmation(null), []),
  };
}

function ContextPreview({ client, reference, onClose }: {
  client: ChatAgentClient; reference: CanonicalChatResourceReference; onClose(): void;
}) {
  const [state, setState] = useState<{ snapshot?: ChatContextSnapshot; error?: string }>({});
  useEffect(() => {
    let current = true;
    void client.preview(reference.id).then((snapshot) => {
      if (current) setState({ snapshot });
    }).catch((failure: unknown) => {
      console.warn("[chat-mentions] Preview unavailable:", failure instanceof Error ? failure.name : "UnknownError");
      if (current) setState({ error: "This Chat context is unavailable. Remove the reference or try again." });
    });
    return () => { current = false; };
  }, [client, reference.id]);
  return <Dialog open onClose={onClose} aria-label={`Context from ${reference.label}`} style={{ ...chatAgentSurfaceStyle, maxWidth: "600px", width: "min(92vw, 600px)" }}>
    <div className="flex items-center justify-between gap-3"><h2 className="min-w-0 truncate text-base font-semibold">{state.snapshot?.title ?? reference.label}</h2>
      <button type="button" className={chatAgentButtonClass} onClick={onClose}>Close preview</button></div>
    <p className="mt-3 text-xs" style={chatAgentMutedStyle}>A fresh snapshot is captured when you send. Tools, attachments, and other Chat references are excluded.</p>
    {state.error ? <p role="alert" className="mt-4 text-sm">{state.error}</p> : state.snapshot ? <>
      <p className="mt-4 text-xs">{state.snapshot.truncated ? "Limited recent context" : "Chat context"} · through message {state.snapshot.throughSeq}</p>
      <pre className="mt-2 max-h-80 overflow-y-auto whitespace-pre-wrap break-words rounded-lg border p-3 font-sans text-sm">{state.snapshot.text || "No committed text in this Chat."}</pre>
    </> : <p role="status" className="mt-4 text-sm">Loading context…</p>}
  </Dialog>;
}

type MentionControlsProps = {
  client?: ChatAgentClient;
  resources: CanonicalChatResourceReference[];
  permissionMode: string;
  confirmed: boolean;
  declined?: boolean;
  retry?: boolean;
  disabled?: boolean;
  onConfirm(value: boolean): void;
  bot?: boolean;
  requiresFullAccess?: boolean;
};

function accessMessage({ bot, requiresFullAccess, confirmed, declined, retry }: MentionControlsProps) {
  if (retry) return confirmed
    ? "Full access on this computer is allowed only for this retry."
    : "Retrying the previous message requires Full access on this computer.";
  if (confirmed) return "Full access on this computer is allowed for this request only.";
  if (declined) return requiresFullAccess
    ? "Full access is off. This Bot needs it on this computer to send this request."
    : "Full access is off for this request.";
  if (requiresFullAccess) return "This Bot needs Full access on this computer for this request.";
  return `Allow this ${bot ? "Bot" : "Agent"} Full access on this computer for this request?`;
}

export function ChatMentionControls(props: MentionControlsProps) {
  const { client, resources, permissionMode, confirmed, declined, disabled, onConfirm } = props;
  const agent = resources.find((resource) => resource.kind === "agent");
  const chats = resources.filter((resource) => resource.kind === "chat");
  const [previewId, setPreviewId] = useState<string | null>(null);
  const preview = chats.find((chat) => chat.id === previewId);
  if (!agent && !chats.length) return null;
  return <div className="grid min-w-0 grid-cols-[minmax(0,1fr)] gap-2 px-3 py-2 text-xs" style={chatAgentMutedStyle}>
    {agent ? <fieldset className="grid min-w-0 gap-2">
      <legend className="max-w-full truncate font-semibold" title={agent.label}>{agent.label}</legend>
      {permissionMode === "full_access" ? <span>Full access on this computer.</span> : <>
        <span role="status">{accessMessage(props)}</span>
        <div className="flex flex-wrap gap-2">
          <Button disabled={disabled} variant="secondary" size="sm" className={chatAgentButtonClass}
            onClick={() => onConfirm(!confirmed)}>{confirmed ? "Revoke" : "Allow once"}</Button>
          {!confirmed && !declined && <Button disabled={disabled} variant="ghost" size="sm" className={chatAgentButtonClass}
            onClick={() => onConfirm(false)}>Not now</Button>}
        </div>
      </>}
    </fieldset> : null}
    {chats.length ? <div className="flex flex-wrap items-center gap-2"><span>Chat context:</span>{chats.map((chat) => (
      <button key={chat.id} type="button" className="max-w-52 truncate rounded-md border px-2 py-1.5 underline-offset-2 hover:underline" aria-label={`Preview ${chat.label}`} title={chat.label} disabled={!client} onClick={() => setPreviewId(chat.id)}>{chat.label}</button>
    ))}</div> : null}
    {client && preview ? <ContextPreview key={preview.id} client={client} reference={preview} onClose={() => setPreviewId(null)} /> : null}
  </div>;
}
