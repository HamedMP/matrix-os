import type { ReactNode } from "react";
import { ChevronRight, Monitor } from "lucide-react";
import { IconButton } from "../studio/primitives/IconButton";
import { ComputerStatusPill, type ComputerStatus } from "./ComputerStatusPill";
import { ComputerIdentityMarkButton } from "../studio/computers/ComputerIdentityMarkButton.js";
import { useComputerIdentityDetails } from "../studio/computers/computer-identity-store.js";
import { ComputerNameInline } from "./ComputerNameInline.js";

interface HostedComputerRowProps {
  /** The Studio id (`computer:primary`): its mark (section 89) leads the row and opens its picker; its name is renamable. */
  computerId?: string;
  /** The default label ('Main computer'); the owner's identity-store name replaces it (t14m (a)). */
  name: string;
  detail: string;
  connection: ComputerStatus;
  onOpen?: () => void;
  /** A host action before the status (Electron's Use / Current switch). */
  action?: ReactNode;
}

/**
 * Figma 3g.8 `3049:12637`: the hosted Matrix computer as the first row of "Your computers". Its state comes from the
 * host's runtime inventory (WS-15), never from the capped owned-computers response.
 */
export function HostedComputerRow(props: HostedComputerRowProps) {
  return props.computerId ? <IdentityHostedComputerRow {...props} computerId={props.computerId} /> : <RowLayout {...props} label={props.name} />;
}

/** Hamed 15:3x: the Main computer is renamed in place through the identity store, the one display name. */
function IdentityHostedComputerRow(props: HostedComputerRowProps & { computerId: string }) {
  const { name } = useComputerIdentityDetails(props.computerId, props.name);
  return <RowLayout {...props} label={name} title={<ComputerNameInline computerId={props.computerId} defaultLabel={props.name} />} />;
}

function RowLayout({ computerId, label, title, detail, connection, onOpen, action }: HostedComputerRowProps & { label: string; title?: ReactNode }) {
  return (
    <li className="mx-computers__row">
      <div className="mx-computers__main">
        {computerId ? <ComputerIdentityMarkButton computerId={computerId} name={label} />
          : <span className="mx-computers__mark" aria-hidden="true"><Monitor size={16} strokeWidth={1.75} /></span>}
        <div className="min-w-0 flex-1">
          {title ?? <span className="truncate text-sm font-medium">{label}</span>}
          <p className="mt-1 truncate text-xs opacity-70">{detail}</p>
        </div>
        <div className="mx-computers__row-actions">
          {action}
          <ComputerStatusPill status={connection} />
          {onOpen ? <IconButton icon={ChevronRight} label={`Open ${label}`} onClick={onOpen} /> : null}
        </div>
      </div>
    </li>
  );
}
