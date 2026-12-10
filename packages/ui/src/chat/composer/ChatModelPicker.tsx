import type {
  CanonicalProviderCatalog,
  CanonicalProviderDriverKind,
  CanonicalProviderInstanceDescriptor,
  CanonicalProviderSetupAction,
} from "@matrix-os/contracts";
import { ChevronDown, Settings02Icon } from "@hugeicons/core-free-icons";
import { HugeiconsIcon } from "@hugeicons/react";
import * as Popover from "@radix-ui/react-popover";
import { useEffect, useRef, useState, type ReactNode } from "react";

import type { CanonicalProviderChoice } from "../../canonical-provider-choice.js";
import { ChatProviderLoadingIndicator } from "../../chat-provider-loading-indicator.js";
import { CompactChatProviderChoices } from "../../compact-chat-provider-choices.js";
import { deriveChatPickerModelRows } from "../../chat-picker-entries.js";
import { StudioModelPickerContent, type StudioModelPickerEffort } from "./StudioModelPicker.js";

/** Studio v2 (M5.4 `3223:6297`): the menu shows the Studio picker content; effort and computer come from the host. */
export interface ChatModelPickerStudio {
  effort?: StudioModelPickerEffort;
  computerLabel?: string;
}

const EMPTY_CATALOG: CanonicalProviderCatalog = { revision: "", drivers: [], instances: [] };

/** "Paid through" for Studio: the selected route's connection label, as the picker rows name it. */
function studioPaidThrough(catalog: CanonicalProviderCatalog | undefined, choices: CanonicalProviderChoice[],
  selected: Pick<CanonicalProviderChoice, "instanceId" | "modelId"> | null): string | undefined {
  if (!catalog || !selected) return undefined;
  return deriveChatPickerModelRows(catalog, choices)
    .find((row) => row.instanceId === selected.instanceId && row.modelId === selected.modelId)?.connectionLabel;
}

function ChatModelPickerFooter({ children }: { children?: ReactNode }) {
  if (!children) return null;
  return (
    <div className="flex items-center gap-2 border-t px-3 py-2.5" style={{ borderColor: "var(--border-default)" }}>
      <div className="min-w-0 flex-1">{children}</div>
    </div>
  );
}

function ChatModelPickerLabel({ label, compactLabel }: { label: string; compactLabel?: { model: string; effort?: string } }) {
  if (!compactLabel) return <span data-slot="provider-model-label" className="truncate @max-[42rem]/chat-composer:hidden">{label}</span>;
  return (
    <span data-slot="provider-model-label" className="flex min-w-0 items-baseline gap-1 @max-[42rem]/chat-composer:hidden">
      <span className="truncate" style={{ color: "var(--text-primary)" }}>{compactLabel.model}</span>
      {compactLabel.effort ? <span className="shrink-0 font-normal" style={{ color: "var(--text-tertiary)" }}>{compactLabel.effort}</span> : null}
    </span>
  );
}

/** The open menu: Studio's M5.4 content, or the classic choices and footer. Every action closes the menu. */
function ChatModelPickerMenu({ catalog, choices, selected, lockedInstanceId, loading, renderDriverIcon, renderIcon, onSelect, onSetupAction,
  onNewChat, menuFooter, studio, close }: {
  catalog?: CanonicalProviderCatalog;
  choices: CanonicalProviderChoice[];
  selected: Pick<CanonicalProviderChoice, "instanceId" | "modelId"> | null;
  lockedInstanceId?: string;
  loading: boolean;
  renderDriverIcon?: (kind: CanonicalProviderDriverKind) => ReactNode;
  renderIcon?: (choice: CanonicalProviderChoice) => ReactNode;
  onSelect: (choice: CanonicalProviderChoice) => void;
  onSetupAction?: (instance: CanonicalProviderInstanceDescriptor, action: CanonicalProviderSetupAction) => void;
  onNewChat?: () => void;
  menuFooter?: ReactNode;
  studio?: ChatModelPickerStudio;
  close: () => void;
}) {
  const choose = (choice: CanonicalProviderChoice) => {
    if (lockedInstanceId && choice.instanceId !== lockedInstanceId) return;
    onSelect(choice);
    close();
  };
  const setupAction = onSetupAction ? (instance: CanonicalProviderInstanceDescriptor, action: CanonicalProviderSetupAction) => {
    close();
    onSetupAction(instance, action);
  } : undefined;
  const newChat = onNewChat ? () => { close(); onNewChat(); } : undefined;
  if (studio) {
    const paidThrough = studioPaidThrough(catalog, choices, selected);
    return <StudioModelPickerContent catalog={catalog ?? EMPTY_CATALOG} choices={choices} selected={selected}
      onSelect={choose} loading={loading} lockedInstanceId={lockedInstanceId} renderDriverIcon={renderDriverIcon}
      onSetupAction={setupAction} onNewChat={newChat}
      {...(studio.computerLabel ? { computerLabel: studio.computerLabel } : {})}
      {...(studio.effort ? { effort: studio.effort } : {})}
      {...(paidThrough ? { paidThrough } : {})} />;
  }
  return <>
    <CompactChatProviderChoices loading={loading} catalog={catalog} choices={choices} renderDriverIcon={renderDriverIcon} renderIcon={renderIcon}
      selected={selected} lockedInstanceId={lockedInstanceId} onSetupAction={setupAction} onNewChat={newChat} onSelect={choose} />
    <ChatModelPickerFooter>{menuFooter}</ChatModelPickerFooter>
  </>;
}

/**
 * Composer-toolbar model and provider picker shared by Web and Electron Desktop
 * Chat. Hosts derive the label and status; this owns the trigger, the catalog
 * popover, and the Agents & providers settings shortcut beside it.
 */
export function ChatModelPicker({
  catalog,
  choices,
  selected,
  label,
  statusLabel,
  triggerIcon,
  instanceId,
  modelId,
  lockedInstanceId,
  disabled = false,
  loading = false,
  menuSide = "top",
  menuZIndex,
  renderDriverIcon,
  renderIcon,
  onSelect,
  onSetupAction,
  onNewChat,
  onOpenSettings,
  openRequest = 0,
  compactLabel,
  menuFooter,
  studio,
}: {
  catalog?: CanonicalProviderCatalog;
  choices: CanonicalProviderChoice[];
  selected: Pick<CanonicalProviderChoice, "instanceId" | "modelId"> | null;
  label: string;
  statusLabel?: string | null;
  triggerIcon: ReactNode;
  instanceId?: string;
  modelId?: string;
  lockedInstanceId?: string;
  disabled?: boolean;
  loading?: boolean;
  menuSide?: "top" | "bottom";
  menuZIndex?: number;
  renderDriverIcon?: (kind: CanonicalProviderDriverKind) => ReactNode;
  renderIcon?: (choice: CanonicalProviderChoice) => ReactNode;
  onSelect: (choice: CanonicalProviderChoice) => void;
  onSetupAction?: (instance: CanonicalProviderInstanceDescriptor, action: CanonicalProviderSetupAction) => void;
  onNewChat?: () => void;
  onOpenSettings: () => void;
  /** Bumping this opens the picker when its trigger is visible. */
  openRequest?: number;
  /** Studio v2 (3034:335): "Opus 5" then the effort in muted text; the full route stays in the tooltip. */
  compactLabel?: { model: string; effort?: string };
  /** Studio v2 (3034:346): rendered at the bottom of the menu, e.g. the effort control. */
  menuFooter?: ReactNode;
  /** Studio composer: M5.4 content at 380 px, with no menu footer and no settings gear. */
  studio?: ChatModelPickerStudio;
}) {
  const [open, setOpen] = useState(false);
  const content = useRef<HTMLDivElement>(null);
  const trigger = useRef<HTMLButtonElement>(null);
  // Escape returns focus to the trigger; a pointer dismissal leaves focus where the owner clicked.
  const escaped = useRef(false);
  useEffect(() => { if (openRequest > 0 && trigger.current?.getClientRects().length) setOpen(true); }, [openRequest]);
  const title = statusLabel ? `${label} · ${statusLabel}` : label;
  const toolbarSettings = studio ? null : <button type="button" aria-label="Open Agents & providers settings" title="Agents & providers"
    className="flex size-8 shrink-0 items-center justify-center rounded-lg outline-none hover:bg-[var(--bg-hover)] focus-visible:ring-2 focus-visible:ring-[var(--composer-focus,var(--accent))]"
    style={{ color: "var(--text-secondary)" }}
    onClick={() => { setOpen(false); onOpenSettings(); }}>
    <HugeiconsIcon icon={Settings02Icon} size={15} strokeWidth={1.5} aria-hidden />
  </button>;
  return <><Popover.Root open={open && !disabled} onOpenChange={setOpen}>
    <Popover.Trigger asChild>
      <button type="button" ref={trigger} disabled={disabled} aria-label="Choose model and provider"
        data-provider-instance={instanceId ?? ""} data-model={modelId ?? ""}
        title={title}
        aria-busy={loading}
        data-slot="provider-model-trigger"
        className="relative flex h-8 min-w-0 max-w-[18rem] items-center gap-1.5 @max-[42rem]/chat-composer:w-8 @max-[42rem]/chat-composer:shrink-0 @max-[42rem]/chat-composer:justify-center @max-[42rem]/chat-composer:gap-0 @max-[42rem]/chat-composer:px-0 rounded-lg px-2 text-sm font-medium outline-none hover:bg-[var(--bg-hover)] focus-visible:ring-2 focus-visible:ring-[var(--composer-focus,var(--accent))] disabled:opacity-50"
        style={{ color: "var(--text-secondary)" }}>
        {triggerIcon}
        <ChatModelPickerLabel label={label} compactLabel={compactLabel} />
        {loading ? <ChatProviderLoadingIndicator /> : null}
        {statusLabel ? <span className="shrink-0 @max-[42rem]/chat-composer:hidden">{statusLabel}</span> : null}
        <HugeiconsIcon icon={ChevronDown} size={13} strokeWidth={1.5} aria-hidden className="shrink-0 @max-[42rem]/chat-composer:hidden" />
        {statusLabel ? <span aria-hidden data-slot="provider-model-unavailable-indicator"
          className="absolute right-1 top-1 hidden size-1.5 rounded-full @max-[42rem]/chat-composer:block"
          style={{ background: "var(--danger)" }} /> : null}
      </button>
    </Popover.Trigger>
    <Popover.Portal><Popover.Content ref={content} tabIndex={-1} onOpenAutoFocus={(event) => { escaped.current = false; event.preventDefault(); content.current?.focus(); }}
      onEscapeKeyDown={() => { escaped.current = true; }}
      onCloseAutoFocus={(event) => { if (!escaped.current) return; event.preventDefault(); trigger.current?.focus(); }} side={menuSide} align="end" sideOffset={10} collisionPadding={16}
      className={`matrix-chat-composer-menu ${studio ? "w-[380px]" : "w-[352px]"} max-w-[calc(100vw-32px)] overflow-x-hidden overflow-y-auto rounded-xl border shadow-xl`}
      style={{ ...(menuZIndex === undefined ? {} : { zIndex: menuZIndex }), maxHeight: "min(520px, calc(100vh - 32px))", borderColor: "var(--border-default)", background: "var(--bg-overlay)", color: "var(--text-primary)" }}
      data-slot="provider-model-picker" data-preferred-side={menuSide} data-variant={studio ? "studio" : undefined}>
      <ChatModelPickerMenu catalog={catalog} choices={choices} selected={selected} lockedInstanceId={lockedInstanceId} loading={loading}
        renderDriverIcon={renderDriverIcon} renderIcon={renderIcon} onSelect={onSelect} onSetupAction={onSetupAction} onNewChat={onNewChat}
        menuFooter={menuFooter} studio={studio} close={() => setOpen(false)} />
    </Popover.Content></Popover.Portal>
  </Popover.Root>
    {toolbarSettings}
  </>;
}
