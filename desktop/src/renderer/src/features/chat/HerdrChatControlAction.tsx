import { useLayoutEffect, useMemo, useRef, useState, type ReactNode } from "react";
import type { CanonicalChatResourceReference } from "@matrix-os/contracts";
import { LEGACY_TERMINAL_CONTROL_COMMAND, TERMINAL_CONTROL_COMMAND } from "@matrix-os/contracts/herdr-terminals";
import { Button } from "@matrix-os/ui";
import { HerdrControlPicker, useConversationalTerminalTarget, type TerminalDiscoveryPage } from "@matrix-os/ui/herdr-sessions";
import type { ApiClient } from "../../lib/api";
import { herdrSessionsRequest } from "../terminal/herdr-desktop-session";
import type { ComposerMentionAction } from "./ComposerMentionActions";

export interface HerdrControlContext {
  api: ApiClient;
  scope: string;
  authGeneration: number;
  runtimeSlot: string;
  computerName?: string;
  readOnly?: boolean;
  draftText?: string;
  terminalDiscovery?: TerminalDiscoveryPage;
}

export interface HerdrControlDraft {
  target: CanonicalChatResourceReference;
  isCurrent(): boolean;
  stage?(): void;
  accepted(): void;
}

/** Keep the editor mounted when settings change, while discarding the previous terminal choice. */
export function HerdrChatControlAction({ control, children }: {
  control?: HerdrControlContext;
  children(action?: ComposerMentionAction, draft?: HerdrControlDraft, choosing?: boolean): ReactNode;
}) {
  const api = control?.api;
  const scope = control?.scope;
  const generation = control?.authGeneration;
  const slot = control?.runtimeSlot;
  const readOnly = control?.readOnly;
  const request = useMemo(() => api && generation !== undefined && slot && !readOnly
    ? herdrSessionsRequest(api.forSession({ authGeneration: generation, runtimeSlot: slot })) : null, [api, generation, slot, readOnly]);
  const identity = useMemo(() => request && scope ? { request, scope } : null, [request, scope]);
  const [manual, setManual] = useState<{
    identity: NonNullable<typeof identity>;
    target?: CanonicalChatResourceReference;
    address?: string;
  } | null>(null);
  const selected = manual?.identity === identity ? manual : null;
  if (manual && !selected) setManual(null);
  const conversation = useConversationalTerminalTarget({
    request: selected ? null : request, scope, text: control?.draftText ?? "",
    page: control?.terminalDiscovery, surface: "desktop",
  });
  const target = selected?.target ?? conversation.bound?.target;
  const current = useRef(target);
  useLayoutEffect(() => {
    current.current = target;
    return () => { current.current = undefined; };
  }, [target]);

  const dismiss = () => {
    if (selected) setManual(null);
    else conversation.remove();
  };
  const action: ComposerMentionAction = {
    kind: "herdr", label: "Terminal Control", keywords: "control terminal computer",
    slashCommand: TERMINAL_CONTROL_COMMAND.descriptorId, consumeTrigger: true,
    legacySlashCommand: LEGACY_TERMINAL_CONTROL_COMMAND.descriptorId,
    select: () => {
      if (!identity) return;
      conversation.remove();
      setManual({ identity });
    },
  };
  const picking = Boolean(selected && !selected.target);
  const address = selected?.address ?? conversation.bound?.address;
  return <>
    {picking && identity && <HerdrControlPicker key={identity.scope}
      request={identity.request} computerName={control?.computerName} onCancel={dismiss}
      onSelect={(value, selectedAddress) => setManual({ identity, target: value, address: selectedAddress })} />}
    {conversation.status && <p role="status" className="px-2 text-sm text-muted-foreground">{conversation.status}</p>}
    {target && <div className="flex items-center gap-2 px-2 pb-1 text-sm">
      <span role="status">Terminal control for this message · {target.label}{address ? ` (${address})` : ""}</span>
      <Button type="button" variant="ghost" size="sm" onClick={dismiss}>Remove</Button>
    </div>}
    {children(identity ? action : undefined, target ? {
      target, isCurrent: () => current.current === target, stage: conversation.stage,
      accepted: () => { if (current.current === target) dismiss(); },
    } : undefined, picking || conversation.pending)}
  </>;
}
