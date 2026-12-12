// The address chip shown next to a terminal's name on tabs and rows (spec 2772 S1).
import type { ReactElement } from "react";

export function TerminalAddress({ address, className }: { address: string; className?: string }): ReactElement {
  return (
    <span className={["matrix-terminal-address", className].filter(Boolean).join(" ")} title={address} aria-label={`Address ${address}`}>
      {address}
    </span>
  );
}
