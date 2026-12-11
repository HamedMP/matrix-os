"use client";

import { useLayoutEffect, useMemo, useRef, useState, type ComponentProps } from "react";
import type { CanonicalChatResourceReference } from "@matrix-os/contracts";
import { Button } from "@matrix-os/ui";
import {
  HerdrControlPicker,
  useConversationalTerminalTarget,
  type HerdrSessionsRequest,
  type TerminalDiscoveryPage,
} from "@matrix-os/ui/herdr-sessions";
import type { ManagedTerminalChatScope } from "@/hooks/managed-terminal-chat-turn";
import { ChatInput } from "./ChatInput";

type Props = ComponentProps<typeof ChatInput> & {
  managedTerminalScope?: ManagedTerminalChatScope;
  terminalDiscovery?: TerminalDiscoveryPage;
};
type Choice = { key: string; bound?: { target: CanonicalChatResourceReference; address: string }; dismissed?: true };
function matchingScope(scope?: ManagedTerminalChatScope, other?: ManagedTerminalChatScope) {
  return Boolean(scope && other && scope.chatId === other.chatId && scope.projectId === other.projectId && scope.worktreeId === other.worktreeId);
}

export function ManagedTerminalChatInput({ managedTerminalScope, terminalDiscovery, matrixGatewayUrl: gatewayUrl, ...props }: Props) {
  const request = useMemo<HerdrSessionsRequest | undefined>(() => gatewayUrl
    ? (path, init) => fetch(`${gatewayUrl}${path}`, { method: init.method, signal: init.signal })
    : undefined, [gatewayUrl]);
  const recovery = props.composer.managedTerminalRecovery;
  const idle = !props.setupAnswer && props.connected && !props.busy;
  const discovery = idle && !props.activeRunId && !recovery ? terminalDiscovery : undefined;
  const scope = managedTerminalScope && request && idle && props.permissionMode === "full_access"
    && (!recovery || matchingScope(managedTerminalScope, recovery)) ? managedTerminalScope : undefined;
  const key = scope ? JSON.stringify([props.scope, gatewayUrl, scope, props.composer.permissionIdentity]) : null;
  const [choice, setChoice] = useState<Choice | null>(null);
  const selected = choice?.key === key ? choice : null;
  if (choice && !selected) setChoice(null);
  const conversation = useConversationalTerminalTarget({
    request: key && !selected && !recovery ? request : undefined, scope: key, text: props.composer.text, page: discovery, surface: "web",
  });
  const bound = selected?.bound ?? conversation.bound;
  const choosing = Boolean(key && (selected || recovery) && !bound && !selected?.dismissed);
  const selectionPending = choosing || conversation.pending;
  const needsSelection = Boolean(recovery && !bound);
  const current = useRef(bound);
  useLayoutEffect(() => {
    current.current = bound;
    return () => { current.current = undefined; };
  }, [bound]);
  const dismiss = () => {
    if (recovery && key) setChoice({ key, dismissed: true });
    else if (selected) setChoice(null);
    else conversation.remove();
  };
  const openPicker = (pickerKey: string) => {
    conversation.remove();
    setChoice({ key: pickerKey });
  };
  const isCurrentTarget = () => current.current === bound && (props.isCurrentAuthority?.() ?? true);
  const stage = conversation.stage;
  const stageTerminalSelection = stage ? () => {
    if (!scope || !isCurrentTarget()) return false;
    stage();
    return true;
  } : undefined;
  const onSubmit: Props["onSubmit"] = async (text, files, options) => {
    if (selectionPending || needsSelection) return false;
    if (!bound || options?.retrySubmission) return (await props.onSubmit(text, files, options)) !== false;
    if (!scope || !isCurrentTarget() || stage) return false;
    current.current = undefined;
    dismiss();
    const attachmentRequestId = recovery?.upload.attachments === props.composer.attachments ? recovery.upload.requestId : undefined;
    let draftWasShown = false;
    let admitted = false;
    // react-doctor-disable-next-line react-hooks-js/todo -- An early throw must preserve the same recovery guard as a rejected submission.
    try {
      const result = await props.onSubmit(text, files, {
        ...options,
        onShown: () => {
          draftWasShown = true;
          options?.onShown?.();
        },
        onAccepted: (chatId) => {
          admitted = true;
          options?.onAccepted?.(chatId);
        },
        managedTerminalControl: { ...scope, target: bound.target, ...(attachmentRequestId ? { attachmentRequestId } : {}) },
      });
      admitted ||= result !== false;
      return result !== false;
    } finally {
      if (!draftWasShown && !admitted) {
        props.composer.requireManagedTerminalSelection(scope, attachmentRequestId ?? options?.clientRequestId ?? props.composer.requestId);
      }
    }
  };

  return <>
    {key && choosing && request && <HerdrControlPicker key={key} managedOnly request={request}
      onCancel={dismiss} onSelect={(target, address) => setChoice({ key, bound: { target, address } })} />}
    {conversation.status && <p role="status" className="px-2 text-sm text-muted-foreground">{conversation.status}</p>}
    {bound && <div className="flex items-center gap-2 px-2 pb-1 text-sm">
      <span role="status">Terminal control for this message · {bound.target.label} ({bound.address})</span>
      <Button type="button" variant="ghost" size="sm" onClick={dismiss}>Remove</Button>
    </div>}
    {needsSelection && !choosing && <div className="flex items-center gap-2 px-2 text-sm">
      <span role="status">{key ? "Choose a terminal to send this message." : "Terminal control is unavailable for this draft."}</span>
      {key && <Button type="button" size="sm" variant="secondary" onClick={() => openPicker(key)}>Choose terminal</Button>}
      <Button type="button" size="sm" variant="ghost" onClick={() => props.composer.clear({
        sentAttachmentIds: props.composer.attachments.map(attachment => attachment.id),
      })}>Discard draft</Button>
    </div>}
    <ChatInput {...props} matrixGatewayUrl={gatewayUrl} onSubmit={onSubmit}
      terminalControlPending={selectionPending || needsSelection}
      onStageTerminalSelection={stageTerminalSelection}
      canRestoreTerminalDraft={matchingScope(managedTerminalScope, props.composer.failedSend?.submission?.managedTerminalControl)}
      onChooseManagedTerminal={key ? () => openPicker(key) : undefined} />
  </>;
}
