"use client";

import { useAuth, useOrganization, useOrganizationList } from "@clerk/nextjs";
import type { OrganizationManagementSummary } from "@matrix-os/contracts";
import { useCallback, useState } from "react";
import { DropdownMenu as DropdownMenuPrimitive } from "radix-ui";
import { createFetchTeamTransport, createTeamClient, OrgSwitcherMenuContent, useFdeCustomers, type FdeCustomerSummary } from "@matrix-os/ui/team";
import { SHELL_Z_INDEX } from "@/lib/shell-layering";
import { clearOrganizationSelection, readOrganizationSelection, writeOrganizationSelection } from "@/lib/organization-selection";
import { InviteMembersDialog } from "./OrganizationDialogs";
import { OrganizationMark } from "./OrganizationMark";
import { useShellOrganizations } from "./useShellOrganizations";
import { useShellOrganizationActions } from "./useShellOrganizationActions";
import { isSelfHostedRuntime } from "@/lib/self-host-mode";

/** Web Desktop / Web Canvas adapter over the shared org switcher (spec 2789 A4, frame 23.1). */
export function OrganizationSwitcherView({ organizations, organizationId, onSelect, onOpenSettings, onOpenInvite, showSettingsAction = true, customers }: {
  organizations: readonly OrganizationManagementSummary[];
  /** Customer orgs served as an FDE (spec 2789 D1). */
  customers?: readonly FdeCustomerSummary[];
  organizationId: string | null;
  onSelect: (organizationId: string | null) => void;
  onOpenSettings?: (organizationId: string) => void;
  onOpenInvite: (organization: OrganizationManagementSummary) => void;
  /** False on the Organization page itself, where a link back to the page would be a no-op. */
  showSettingsAction?: boolean;
}) {
  return (
    <OrgSwitcherMenuContent
      tone="web"
      zIndex={SHELL_Z_INDEX.popover}
      organizations={organizations}
      organizationId={organizationId}
      {...(customers ? { customers } : {})}
      renderMark={(name, size) => <OrganizationMark name={name} className={size >= 36 ? "size-9" : "size-5"} />}
      onSelect={onSelect}
      onOpenInvite={onOpenInvite}
      showSettingsAction={showSettingsAction}
      {...(onOpenSettings ? { onOpenSettings } : {})}
    />
  );
}

export function OrganizationSwitcher({ onOpenSettings }: { onOpenSettings: (section: "organization") => void }) {
  // react-doctor-disable-next-line react-doctor/no-hydration-branch-on-browser-global -- the root layout supplies the same self-hosted flag in the server env and browser document
  if (isSelfHostedRuntime() || process.env.NEXT_PUBLIC_E2E_TEST_BYPASS === "1") return null;
  return <ClerkOrganizationSwitcher onOpenSettings={onOpenSettings} />;
}

function ClerkOrganizationSwitcher({ onOpenSettings }: { onOpenSettings: (section: "organization") => void }) {
  const [refreshKey, setRefreshKey] = useState(0);
  const refresh = useCallback(() => setRefreshKey((current) => current + 1), []);
  const listing = useShellOrganizations(refreshKey);
  if (listing.state !== "loaded") return null;
  return <OrganizationSwitcherMenu organizations={listing.organizations} onChanged={refresh} onOpenSettings={() => onOpenSettings("organization")} />;
}

/**
 * The Clerk-backed switcher over an organization listing the caller already holds, so the
 * Organization page can mount it without a second directory read. Callers must already be
 * inside a Clerk-enabled host.
 */
export function OrganizationSwitcherMenu({ organizations, onChanged, onOpenSettings, showSettingsAction = true }: {
  organizations: readonly OrganizationManagementSummary[];
  onChanged: () => void;
  onOpenSettings?: (organizationId: string) => void;
  showSettingsAction?: boolean;
}) {
  const { userId } = useAuth();
  const { organization } = useOrganization();
  const { isLoaded, setActive } = useOrganizationList();
  const [inviteOrganization, setInviteOrganization] = useState<OrganizationManagementSummary | null>(null);
  const [failedName, setFailedName] = useState<string | null>(null);
  const actions = useShellOrganizationActions(inviteOrganization?.organizationId ?? null, onChanged);
  const customers = useFdeCustomers(fdeClient());
  if (!isLoaded || !setActive || organizations.length === 0) return null;

  const select = (organizationId: string | null) => {
    const actorId = userId ?? null;
    const previous = readOrganizationSelection(actorId);
    writeOrganizationSelection(actorId, organizationId ?? "personal");
    setFailedName(null);
    void setActive({ organization: organizationId }).catch((error: unknown) => {
      console.warn("[organization-management] activation failed", error instanceof Error ? error.name : "UnknownError");
      if (previous) writeOrganizationSelection(actorId, previous);
      else clearOrganizationSelection(actorId);
      setFailedName(organizationId ? organizations.find((candidate) => candidate.organizationId === organizationId)?.name ?? "organization" : "Personal");
    });
  };

  return (
    <>
      <DropdownMenuPrimitive.Root>
        <OrganizationSwitcherView organizations={organizations} customers={customers} organizationId={organization?.id ?? null} onSelect={select} onOpenSettings={onOpenSettings} showSettingsAction={showSettingsAction} onOpenInvite={setInviteOrganization} />
      </DropdownMenuPrimitive.Root>
      {failedName ? <span role="alert" className="sr-only">Couldn&apos;t switch to {failedName}. Try again.</span> : null}
      {actions.error ? <span role="alert" className="sr-only">{actions.error}</span> : null}
      {inviteOrganization ? <InviteMembersDialog organization={inviteOrganization} open busy={actions.busy} onOpenChange={(open) => { if (!open) setInviteOrganization(null); }} onSubmit={async (input) => {
        if (await actions.run((client) => client.invite(input.emailAddresses, input.role))) setInviteOrganization(null);
      }} /> : null}
    </>
  );
}

let sharedFdeClient: ReturnType<typeof createTeamClient> | null = null;
/** One team client per page for the switcher's FDE read; null during server render. */
function fdeClient() {
  if (typeof window === "undefined") return null;
  sharedFdeClient ??= createTeamClient(createFetchTeamTransport({ baseUrl: () => window.location.origin }));
  return sharedFdeClient;
}
