import { Folder, GitBranch, Monitor, ShieldCheck } from "lucide-react";

/**
 * 3b.2 context row under the composer: where the chat runs (project · branch · computer) and its permission
 * ("Ask before commands"). Items the host does not know are omitted, never shown as placeholders.
 */
export function ComposerContextRow({ projectName, branch, computerLabel, permissionLabel }: {
  projectName?: string; branch?: string; computerLabel?: string; permissionLabel?: string;
}) {
  const where = [
    projectName ? { key: "project", icon: Folder, label: projectName } : null,
    branch ? { key: "branch", icon: GitBranch, label: branch } : null,
    computerLabel ? { key: "computer", icon: Monitor, label: computerLabel } : null,
  ].filter((item): item is NonNullable<typeof item> => item !== null);
  if (!where.length && !permissionLabel) return null;
  return (
    <div className="flex flex-wrap items-center gap-3 px-2 pt-1.5 text-xs" style={{ color: "var(--text-tertiary, var(--text-secondary))" }} data-testid="composer-context-row">
      {where.map(({ key, icon: Icon, label }) => (
        <span key={key} className="inline-flex min-w-0 items-center gap-1"><Icon size={12} aria-hidden /><span className="truncate">{label}</span></span>
      ))}
      {permissionLabel ? <span className="ml-auto inline-flex items-center gap-1"><ShieldCheck size={12} aria-hidden />{permissionLabel}</span> : null}
    </div>
  );
}
