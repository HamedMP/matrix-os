"use client";

import { useLayoutEffect, useMemo, useRef, useState, type ComponentProps } from "react";
import type { CanonicalChatResourceReference } from "@matrix-os/contracts";
import { Button } from "@matrix-os/ui";
import {
  HerdrControlPicker,
  requestedManagedTerminalAddress,
  requestedTerminalChoice,
  TERMINAL_RECOMMENDATION_CONTINUATION,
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
  const numberedChoice = discovery?.choices.find(choice => choice.address === discoveryAddress && choice.address.startsWith("matrix:"));
  const keyFor = (target?: string, page?: string) => scope
    ? JSON.stringify([props.scope, gatewayUrl, scope, props.composer.permissionIdentity, target, page]) : null;
  const recommendationKey = discovery?.recommendation ? keyFor(discovery.recommendation.address, discovery.id) : null;
  const [ignoredRecommendation, setIgnoredRecommendation] = useState<string | null>(null);
  const recommendation = recommendationKey && recommendationKey !== ignoredRecommendation && !explicitTarget && !numberedChoice
    ? discovery?.recommendation : undefined;
  const discoveryChoice = numberedChoice ?? recommendation;
  const manualTarget = explicitTarget ?? numberedChoice?.address;
  const manualKey = keyFor(manualTarget, numberedChoice ? discovery?.id : undefined);
  const requestedTarget = explicitTarget ?? discoveryChoice?.address;
  const key = recommendation ? recommendationKey : manualKey;
  const [choice, setChoice] = useState<Choice | null>(null);
  const selected = choice?.key === key ? choice : null;
  if (choice && !selected) setChoice(null);
  const choosing = Boolean(key && (selected || requestedTarget || recovery) && !selected?.target && !selected?.dismissed);
  const selectionPending = choosing && !recommendation;
  const needsSelection = Boolean(recovery && !selected?.target);
  const current = useRef<Choice | null>(null);
  useLayoutEffect(() => {
    current.current = selected;
    return () => { current.current = null; };
  }, [selected]);
  const dismiss = () => setChoice(key && (requestedTarget || recovery) ? { key, dismissed: true } : null);
  const onSubmit: Props["onSubmit"] = (text, files, options) => {
    if (selectionPending || needsSelection) return Promise.resolve(false);
    if (!selected?.target || options?.retrySubmission) return props.onSubmit(text, files, options);
    if (!scope || current.current !== selected || (props.isCurrentAuthority && !props.isCurrentAuthority())) {
      return Promise.resolve(false);
    }
    current.current = null;
    setChoice(null);
    const attachmentRequestId = recovery?.upload.attachments === props.composer.attachments ? recovery.upload.requestId : undefined;
    return props.onSubmit(text, files, {
      ...options,
      managedTerminalControl: { ...scope, target: selected.target, ...(attachmentRequestId ? { attachmentRequestId } : {}) },
    });
  };

  return <>
    {discovery && (discovery.choices.length > 0 || !scope) && <TerminalDiscoveryResults page={discovery} canChoose={Boolean(scope)} />}
    {key && choosing && request && <HerdrControlPicker key={key} managedOnly request={request}
      requestedTarget={requestedTarget} discoveryChoice={discoveryChoice} recommended={Boolean(recommendation)} onCancel={dismiss}
      onSelect={(target, address) => {
        if (recommendation && !props.composer.text.trim()) props.composer.setText(TERMINAL_RECOMMENDATION_CONTINUATION);
        setChoice({ key, target, address });
      }} />}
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
      terminalControlPending={selectionPending || needsSelection}
      canRestoreTerminalDraft={matchingScope(managedTerminalScope, props.composer.failedSend?.submission?.managedTerminalControl)}
      onChooseManagedTerminal={manualKey ? () => {
        setIgnoredRecommendation(recommendationKey);
        setChoice({ key: manualKey });
      } : undefined} />
  </>;
}
