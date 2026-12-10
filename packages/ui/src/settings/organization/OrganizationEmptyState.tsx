import type { ReactNode } from "react";
import { Users } from "lucide-react";
import { Button } from "../../Button.js";
import { EmptyState } from "../../studio/shell/EmptyState.js";

export function OrganizationEmptyState({ actions }: { actions?: ReactNode }) {
  return <EmptyState icon={Users} title="No organization" description="Open an invite link to join." actions={actions} />;
}

export function IncompleteOrganizationDirectory({ onRetry }: { onRetry: () => void }) {
  return (
    <div role="alert" className="mx-settings-error">
      <p>Couldn&apos;t load all your organizations.</p>
      <Button tone="studio" variant="outline" size="sm" onClick={onRetry}>Retry</Button>
    </div>
  );
}
