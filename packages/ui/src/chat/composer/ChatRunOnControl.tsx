import * as Popover from "@radix-ui/react-popover";
import { ChevronDown, Monitor } from "lucide-react";
import { useMemo, useState } from "react";
import type { CanonicalProviderCatalog } from "@matrix-os/contracts";
import { deriveChatPickerEntries } from "../../chat-picker-entries.js";
import { useComputerBinding } from "../../computers/computer-binding.js";
import { assignComputerIdentities } from "../../studio/computers/computer-identity.js";
import { ComputerMark } from "../../studio/primitives/ComputerMark.js";
import { ChatRunOnMenu, type ChatRunOnComputer } from "./ChatRunOnMenu.js";

/** One of the owner's computers, as the host's inventory knows it. */
export interface ChatRunOnChoice {
  /** `computer:<runtimeSlot>`, the id the ComputerBinding and Studio use. */
  id: string;
  name: string;
  /** Harness labels it can run; the host knows them only for the computer it is connected to. */
  harnesses?: string[];
  /** Why it can't be chosen ("Offline", "Unavailable"). */
  unavailableReason?: string;
}

export const RUN_ON_STARTED_CHAT = "Start a new chat to switch";

/** The harnesses a catalog can run now, named as the model picker names them. */
export function chatRunOnHarnessLabels(catalog: CanonicalProviderCatalog | null | undefined): string[] {
  if (!catalog) return [];
  return deriveChatPickerEntries(catalog)
    .filter((entry) => entry.instances.some((instance) => instance.availability === "available"))
    .map((entry) => entry.label);
}

/**
 * Figma 93.5 "Chat · run on a computer": the composer context row's computer item opens the Run on menu. The selected
 * computer is the bound one (ComputerBinding) when bound, else the host's current computer. A new or empty chat may
 * switch; a started chat stays on its computer and the others say "Start a new chat to switch". Harness login pills
 * wait for WS-15's 93.6 per-computer login projection, so none are shown yet.
 */
export function ChatRunOnControl({ computers, currentId, currentLabel, chatStarted, onSelect, menuZIndex, menuSide = "top" }: {
  computers: readonly ChatRunOnChoice[];
  currentId?: string;
  /** Shown until the inventory names the current computer. */
  currentLabel?: string;
  chatStarted: boolean;
  onSelect: (computerId: string) => void;
  menuZIndex?: number;
  menuSide?: "top" | "bottom";
}) {
  const [open, setOpen] = useState(false);
  const binding = useComputerBinding();
  const boundId = binding.status === "bound" ? binding.binding.computerId : undefined;
  const selectedId = boundId && computers.some((computer) => computer.id === boundId) ? boundId : currentId;
  const ids = computers.map((computer) => computer.id).join("\n");
  const identities = useMemo(() => assignComputerIdentities(ids ? ids.split("\n") : []), [ids]);
  const name = computers.find((computer) => computer.id === selectedId)?.name ?? currentLabel;
  if (!name) return null;
  if (computers.length === 0) {
    return <span className="inline-flex min-w-0 items-center gap-1"><Monitor size={12} aria-hidden /><span className="truncate">{name}</span></span>;
  }
  const items: ChatRunOnComputer[] = computers.map((computer) => {
    const identity = identities.get(computer.id);
    const other = computer.id !== selectedId;
    const disabledReason = other && chatStarted ? RUN_ON_STARTED_CHAT : other ? computer.unavailableReason : undefined;
    return {
      id: computer.id, name: computer.name, harnesses: computer.harnesses ?? [],
      ...(identity ? { mark: <ComputerMark identity={identity} /> } : {}),
      ...(disabledReason ? { disabledReason } : {}),
    };
  });
  return (
    <Popover.Root open={open} onOpenChange={setOpen}>
      <Popover.Trigger asChild>
        <button type="button" aria-label={`Run on ${name}`} title="Run on"
          className="inline-flex min-w-0 items-center gap-1 rounded-md outline-none hover:text-[var(--text-primary)] focus-visible:ring-2 focus-visible:ring-[var(--composer-focus,var(--accent))]">
          <Monitor size={12} aria-hidden /><span className="truncate">{name}</span><ChevronDown size={10} aria-hidden />
        </button>
      </Popover.Trigger>
      <Popover.Portal>
        <Popover.Content side={menuSide} align="start" sideOffset={8} collisionPadding={16} data-slot="run-on-menu"
          className="max-w-[calc(100vw-32px)] overflow-y-auto outline-none"
          style={{ ...(menuZIndex === undefined ? {} : { zIndex: menuZIndex }), width: 360, maxHeight: "min(480px, calc(100vh - 32px))",
            background: "var(--studio-surface-raised, var(--bg-overlay))", border: "1px solid var(--studio-border-default, var(--border-default))",
            borderRadius: 12, boxShadow: "var(--studio-shadow-dialog)" }}>
          <ChatRunOnMenu computers={items} {...(selectedId ? { selectedId } : {})}
            onSelect={(id) => { setOpen(false); if (id !== selectedId) onSelect(id); }} />
        </Popover.Content>
      </Popover.Portal>
    </Popover.Root>
  );
}
