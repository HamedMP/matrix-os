import { CodeXml, Folder, Layers, Monitor, Search, SquareTerminal, MessageSquare } from "lucide-react";
import type { ComponentProps } from "react";
import { Button } from "../../../Button.js";
import { Input } from "../../../Input.js";
import { SessionMark as HarnessMark } from "../sessions/SessionMark.js";
import { STUDIO_COMPUTER_ICONS } from "../../icon-map.js";
import { SpaceMark, icons } from "../ui/index.js";
import { pageStatuses, sessionFacts } from "./pageData.js";
import type { PlaceRow, SessionRow } from "./pageTypes.js";

export function PageButton({ variant = "ghost", ...props }: ComponentProps<typeof Button>) {
  return <Button tone="studio" size="sm" variant={variant} {...props} />;
}

export function PageSearch({ label, placeholder, query, onChange }: {
  label: string; placeholder: string; query: string; onChange(query: string): void;
}) {
  return <label className="st-lib-page-search">
    <Search size={15} aria-hidden />
    <Input tone="studio" type="search" aria-label={label} placeholder={placeholder} value={query} onChange={(event) => onChange(event.target.value)} />
  </label>;
}

const colorTokens: Record<string, string> = {
  yellow: "var(--studio-computer-yellow)", blue: "var(--studio-tint-text-info)", violet: "var(--studio-computer-violet)",
  cyan: "var(--studio-computer-cyan)", pink: "var(--studio-computer-pink)", brown: "var(--studio-computer-brown)",
  green: "var(--studio-tint-text-done)", slate: "var(--studio-computer-slate)", red: "var(--studio-status-failed)",
  magenta: "var(--studio-computer-fuchsia)", lime: "var(--studio-computer-lime)", fuchsia: "var(--studio-computer-fuchsia)",
};

export function PagePlaceMark({ row, appearance }: { row: PlaceRow; appearance?: { icon?: string; color?: string } }) {
  if (row.scope.kind === "space") return <SpaceMark space={{ icon: appearance?.icon, color: colorTokens[appearance?.color ?? "yellow"] ?? colorTokens.yellow }} />;
  if (appearance?.icon && Object.hasOwn(icons, appearance.icon)) {
    const Mark = icons[appearance.icon as keyof typeof icons];
    return <Mark className="st-lib-page-place-icon" data-color={appearance.color} size={16} aria-hidden />;
  }
  if (row.scope.kind === "project") {
    return <span className="st-lib-page-monogram" data-color={appearance?.color} aria-hidden>{Array.from(row.label)[0]?.toLowerCase()}</span>;
  }
  const Mark = row.computer ? STUDIO_COMPUTER_ICONS[row.computer.kind] : Monitor;
  return <Mark className="st-lib-page-place-icon" size={16} aria-hidden />;
}

export function SessionMark({ row }: { row: SessionRow }) {
  const { kind, driver } = sessionFacts(row);
  if (kind === "agent" || driver) return <HarnessMark driver={driver} label={driver ?? "Agent session"} size={17} />;
  const Mark = kind === "chat" ? MessageSquare : SquareTerminal;
  return <Mark size={17} aria-hidden />;
}

export function SessionBadge({ row, onClick }: { row: SessionRow; onClick: () => void }) {
  const status = sessionFacts(row).status;
  return <PageButton className="st-lib-page-badge" data-status={status} onClick={onClick}>{pageStatuses[status]}</PageButton>;
}

export const PlaceIcons = { all: Monitor, computer: Monitor, project: Folder, space: Layers, code: CodeXml };
