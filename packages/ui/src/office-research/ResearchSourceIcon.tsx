import { CalendarDays, File, FileText, LayoutGrid, Mail } from "lucide-react";
import { MCP_SERVICE_MARKS } from "../integrations/mcp-service-marks.js";
import type { ResearchIconKind } from "./research-model.js";

type CatalogMarkId = "gmail" | "jira" | "notion";

/**
 * A brand mark from the shared MCP catalog (one source for brand colours), glyph only so it fits the
 * 14 px row. research.css puts it on an inverse tile in Dark, where Jira and Notion would lose contrast.
 */
function CatalogMark({ id }: { id: CatalogMarkId }) {
  const mark = MCP_SERVICE_MARKS[id];
  if (!mark || mark.kind !== "glyph") return null;
  return (
    <span className="mxr-mark" data-mark={id}>
      <svg viewBox="0 0 24 24" aria-hidden="true" focusable="false"><path d={mark.path} fill={mark.color} /></svg>
    </span>
  );
}

/**
 * The 14 px source glyph. Live sources (note, app, email, calendar) get neutral glyphs: mail may come
 * from any provider. The Gmail, Jira and Notion marks and the Org drive file appear only through the
 * seeded Figma fixture.
 */
export function ResearchSourceIcon({ kind }: { kind: ResearchIconKind }) {
  switch (kind) {
    case "gmail": case "jira": case "notion": return <CatalogMark id={kind} />;
    case "email": return <Mail size={14} strokeWidth={1.33} aria-hidden="true" />;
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
