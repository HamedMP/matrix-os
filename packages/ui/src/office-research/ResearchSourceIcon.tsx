import { CalendarDays, File, FileText, LayoutGrid } from "lucide-react";
import { MCP_SERVICE_MARKS } from "../integrations/mcp-service-marks.js";
import type { ResearchIconKind } from "./research-model.js";

const MARK_IDS = { email: "gmail", jira: "jira", notion: "notion" } as const satisfies Partial<Record<ResearchIconKind, string>>;

/**
 * A brand mark from the shared MCP catalog (one source for brand colours), glyph only so it fits the
 * 14 px row. research.css puts it on a light tile in Dark, where Jira and Notion would lose contrast.
 */
function CatalogMark({ id }: { id: (typeof MARK_IDS)[keyof typeof MARK_IDS] }) {
  const mark = MCP_SERVICE_MARKS[id];
  if (!mark || mark.kind !== "glyph") return null;
  return (
    <span className="mxr-mark" data-mark={id}>
      <svg viewBox="0 0 24 24" aria-hidden="true" focusable="false"><path d={mark.path} fill={mark.color} /></svg>
    </span>
  );
}

/**
 * The 14 px source glyph. Live sources: note, app, email (Gmail, as in Figma) and calendar. The Org drive,
 * Jira and Notion glyphs appear only through the seeded Figma fixture.
 */
export function ResearchSourceIcon({ kind }: { kind: ResearchIconKind }) {
  switch (kind) {
    case "email": case "jira": case "notion": return <CatalogMark id={MARK_IDS[kind]} />;
    case "org_drive": return <File size={14} strokeWidth={1.33} aria-hidden="true" />;
    case "note": return <FileText size={14} strokeWidth={1.33} aria-hidden="true" />;
    case "app": return <LayoutGrid size={14} strokeWidth={1.33} aria-hidden="true" />;
    case "calendar": return <CalendarDays size={14} strokeWidth={1.33} aria-hidden="true" />;
    default: {
      const unreachable: never = kind;
      return unreachable;
    }
  }
}
