import { ChevronRight, Monitor } from "lucide-react";
import { IconButton } from "../studio/primitives/IconButton";
import { Pill } from "../studio/primitives/Pill";

const PILL = {
  connected: { tone: "done", label: "Connected" },
  reconnecting: { tone: "working", label: "Reconnecting" },
  offline: { tone: "neutral", label: "Offline" },
} as const;

/**
 * Figma 3g.8 `3049:12637`: the hosted Matrix computer as the first row of "Your computers". Its state comes from the
 * host's runtime inventory (WS-15), never from the capped owned-computers response.
 */
export function HostedComputerRow({ name, detail, connection, onOpen }: {
  name: string;
  detail: string;
  connection: keyof typeof PILL;
  onOpen?: () => void;
}) {
  const pill = PILL[connection];
  return (
    <li className="mx-computers__row">
      <div className="mx-computers__main">
        <span className="mx-computers__mark" aria-hidden="true"><Monitor size={16} strokeWidth={1.75} /></span>
        <div className="min-w-0 flex-1">
          <span className="truncate text-sm font-medium">{name}</span>
          <p className="mt-1 truncate text-xs opacity-70">{detail}</p>
        </div>
        <div className="mx-computers__row-actions">
          <Pill tone={pill.tone}>{pill.label}</Pill>
          {onOpen ? <IconButton icon={ChevronRight} label={`Open ${name}`} onClick={onOpen} /> : null}
        </div>
      </div>
    </li>
  );
}
