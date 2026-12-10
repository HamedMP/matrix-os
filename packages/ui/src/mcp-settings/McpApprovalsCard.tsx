"use client";
import { Button } from "../Button.js";
import { SettingsCard, SettingsRow } from "../settings/SettingsRow.js";
import { useRevisionedPreference, type RevisionedPreference } from "../settings/use-revisioned-preference.js";
import { Switch } from "../studio/primitives/Switch.js";
import { MCP_RETRY_LABEL } from "./model.js";

export interface McpApprovals { askWrites: boolean; autoReadOnly: boolean; coordinators: boolean }

const ROWS: ReadonlyArray<{ key: keyof McpApprovals; label: string; description: string }> = [
  { key: "askWrites", label: "Ask before tools that write", description: "Creating issues, sending messages, changing data." },
  { key: "autoReadOnly", label: "Auto-approve read-only tools", description: "Search, list and read tools run without asking." },
  { key: "coordinators", label: "Let coordinators approve for their workers", description: "Follows orchestration rules · approvals shown." },
];

/**
 * Figma 3g.19 "Approvals · Who can call what without asking": the owner's MCP approval policy, saved on the Main
 * gateway (WS-15 f6ac8ae4ff, /api/studio/mcp-approvals). Each switch writes only its own field.
 */
export function McpApprovalsCard(props: RevisionedPreference<McpApprovals>) {
  const { value, failed, saving, notice, write, retry } = useRevisionedPreference(props, "mcp-approvals");
  return (
    <SettingsCard title="Approvals" description="Who can call what without asking.">
      {failed === "refused" ? <SettingsRow label="Approval settings are unavailable right now." /> : null}
      {failed === "failed" ? (
        <SettingsRow label="Approval settings are unavailable right now."
          control={<Button tone="studio" variant="outline" size="sm" onClick={retry}>{MCP_RETRY_LABEL}</Button>} />
      ) : null}
      {value ? ROWS.map((row) => (
        <SettingsRow key={row.key} label={row.label} description={row.description} control={
          <Switch label={row.label} checked={value[row.key]} disabled={saving}
            onCheckedChange={(on) => void write({ [row.key]: on } as Partial<McpApprovals>)} />} />
      )) : null}
      {notice ? <p className="mx-mcp__note" role="status">{notice}</p> : null}
    </SettingsCard>
  );
}
