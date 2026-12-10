import { ChevronRight, Monitor } from "lucide-react";
import { IconButton } from "../studio/primitives/IconButton";
import { ComputerStatusPill } from "./ComputerStatusPill";
import { ComputerIdentityMarkButton } from "../studio/computers/ComputerIdentityMarkButton.js";

/**
 * Figma 3g.8 `3049:12637`: the hosted Matrix computer as the first row of "Your computers". Its state comes from the
 * host's runtime inventory (WS-15), never from the capped owned-computers response.
 */
export function HostedComputerRow({ computerId, name, detail, connection, onOpen }: {
  /** The Studio id (`computer:primary`): its mark (section 89) leads the row and opens its picker. */
  computerId?: string;
  name: string;
  detail: string;
  connection: "connected" | "reconnecting" | "offline";
  onOpen?: () => void;
}) {
  return (
    <li className="mx-computers__row">
      <div className="mx-computers__main">
        {computerId ? <ComputerIdentityMarkButton computerId={computerId} name={name} />
          : <span className="mx-computers__mark" aria-hidden="true"><Monitor size={16} strokeWidth={1.75} /></span>}
        <div className="min-w-0 flex-1">
          <span className="truncate text-sm font-medium">{name}</span>
          <p className="mt-1 truncate text-xs opacity-70">{detail}</p>
        </div>
        <div className="mx-computers__row-actions">
          <ComputerStatusPill status={connection} />
          {onOpen ? <IconButton icon={ChevronRight} label={`Open ${name}`} onClick={onOpen} /> : null}
        </div>
      </div>
    </li>
  );
}
