"use client";

import { useLayoutEffect, useMemo, useRef, useState, type ComponentProps } from "react";
import type { CanonicalChatResourceReference } from "@matrix-os/contracts";
import { Button } from "@matrix-os/ui";
import {
  HerdrControlPicker,
  requestedManagedTerminalAddress,
  requestedTerminalChoice,
  TerminalDiscoveryResults,
  type HerdrSessionsRequest,
  type TerminalDiscoveryPage,
} from "@matrix-os/ui/herdr-sessions";
import type { ManagedTerminalChatScope } from "@/hooks/managed-terminal-chat-turn";
import { ChatInput } from "./ChatInput";

type Props = ComponentProps<typeof ChatInput> & {
  managedTerminalScope?: ManagedTerminalChatScope;
  terminalDiscovery?: TerminalDiscoveryPage;
};
type Choice = { key: string; target?: CanonicalChatResourceReference; address?: string; dismissed?: true };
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
  const explicitTarget = requestedManagedTerminalAddress(props.composer.text);
  const discoveryAddress = scope && !explicitTarget ? requestedTerminalChoice(props.composer.text, discovery) : undefined;
  const discoveryChoice = discovery?.choices.find(choice => choice.address === discoveryAddress && choice.address.startsWith("matrix:"));
  const requestedTarget = explicitTarget ?? discoveryChoice?.address;
  const discoveryId = discoveryChoice ? discovery?.id : undefined;
  const key = scope ? JSON.stringify([props.scope, gatewayUrl, scope, props.composer.permissionIdentity, requestedTarget, discoveryId]) : null;
  const [choice, setChoice] = useState<Choice | null>(null);
  const selected = choice?.key === key ? choice : null;
  if (choice && !selected) setChoice(null);
  const choosing = Boolean(key && (selected || requestedTarget || recovery) && !selected?.target && !selected?.dismissed);
  const needsSelection = Boolean(recovery && !selected?.target);
  const current = useRef<Choice | null>(null);
  useLayoutEffect(() => {
    current.current = selected;
    return () => { current.current = null; };
  }, [selected]);
  const dismiss = () => setChoice(key && (requestedTarget || recovery) ? { key, dismissed: true } : null);
  const onSubmit: Props["onSubmit"] = async (text, files, options) => {
    if (choosing || needsSelection) return false;
    if (!selected?.target || options?.retrySubmission) return (await props.onSubmit(text, files, options)) !== false;
    if (!scope || current.current !== selected || (props.isCurrentAuthority && !props.isCurrentAuthority())) {
      return false;
    }
    current.current = null;
    setChoice(null);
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
        managedTerminalControl: { ...scope, target: selected.target, ...(attachmentRequestId ? { attachmentRequestId } : {}) },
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
    {discovery && <TerminalDiscoveryResults page={discovery} canChoose={Boolean(scope)} />}
    {key && choosing && request && <HerdrControlPicker key={key} managedOnly request={request}
      requestedTarget={requestedTarget} discoveryChoice={discoveryChoice} onCancel={dismiss}
      onSelect={(target, address) => setChoice({ key, target, address })} />}
    {selected?.target && <div className="flex items-center gap-2 px-2 pb-1 text-sm">
      <span role="status">Terminal control for this message · {selected.target.label} ({selected.address})</span>
      <Button type="button" variant="ghost" size="sm" onClick={dismiss}>Remove</Button>
    </div>}
    {needsSelection && !choosing && <div className="flex items-center gap-2 px-2 text-sm">
      <span role="status">{key ? "Choose a terminal to send this message." : "Terminal control is unavailable for this draft."}</span>
      {key && <Button type="button" size="sm" variant="secondary" onClick={() => setChoice({ key })}>Choose terminal</Button>}
      <Button type="button" size="sm" variant="ghost" onClick={() => props.composer.clear({
        sentAttachmentIds: props.composer.attachments.map(attachment => attachment.id),
      })}>Discard draft</Button>
    </div>}
    <ChatInput {...props} matrixGatewayUrl={gatewayUrl} onSubmit={onSubmit}
      terminalControlPending={choosing || needsSelection}
      canRestoreTerminalDraft={matchingScope(managedTerminalScope, props.composer.failedSend?.submission?.managedTerminalControl)}
      onChooseManagedTerminal={key ? () => setChoice({ key }) : undefined} />
  </>;
}
