import * as DropdownMenu from "@radix-ui/react-dropdown-menu";
import type { OrganizationManagementSummary } from "@matrix-os/contracts";
import { createFetchTeamTransport, createTeamClient, OrgSwitcherMenuContent, useFdeCustomers, type FdeCustomerSummary } from "@matrix-os/ui/team";
import { useCallback, useEffect, useState } from "react";
import { DESKTOP_Z_INDEX } from "../../design/layering";
import { useConnection } from "../../stores/connection";
import { useTabs } from "../../stores/tabs";
import { useUi } from "../../stores/ui";
import { useDesktopOrganizations } from "../collaboration/useDesktopOrganizations";
import { InviteMembersDialog } from "./OrganizationDialogs";
import { OrganizationMark } from "./OrganizationMark";
import { useDesktopOrganizationActions } from "./useDesktopOrganizationActions";

/** Electron Desktop adapter over the shared org switcher (spec 2789 A4, frame 23.1). */
export function OrganizationSwitcherView({
  organizations,
  organizationId,
  onSelect,
  onOpenSettings,
  onOpenInvite,
  showSettingsAction = true,
  customers,
}: {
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
      tone="electron"
      align="end"
      zIndex={DESKTOP_Z_INDEX.popover}
      organizations={organizations}
      organizationId={organizationId}
      {...(customers ? { customers } : {})}
      renderMark={(name, size) => <OrganizationMark name={name} size={size} />}
      onSelect={onSelect}
      onOpenInvite={onOpenInvite}
      showSettingsAction={showSettingsAction}
      {...(onOpenSettings ? { onOpenSettings } : {})}
    />
  );
}

export default function OrganizationSwitcher() {
  const [refreshKey, setRefreshKey] = useState(0);
  const listing = useDesktopOrganizations(refreshKey);
  const selectOrganization = useConnection((state) => state.selectOrganization);
  const openTab = useTabs((state) => state.openTab);
  const requestSettingsSection = useUi((state) => state.requestSettingsSection);
  const refresh = useCallback(() => setRefreshKey((current) => current + 1), []);

  if (listing.state !== "loaded") return null;
  const openSettings = (selectedOrganizationId: string) => {
    selectOrganization(selectedOrganizationId);
    requestSettingsSection("organization");
    openTab({ kind: "settings", title: "Settings" });
  };
  return <OrganizationSwitcherMenu organizations={listing.organizations} onChanged={refresh} onOpenSettings={openSettings} />;
}

/**
 * The switcher over an organization listing the caller already holds, so the
 * Organization page can mount it without a second directory read.
 */
export function OrganizationSwitcherMenu({
  organizations,
  onChanged,
  onOpenSettings,
  showSettingsAction = true,
}: {
  organizations: readonly OrganizationManagementSummary[];
  onChanged: () => void;
  onOpenSettings?: (organizationId: string) => void;
  showSettingsAction?: boolean;
}) {
  const [open, setOpen] = useState(false);
  const [inviteOrganization, setInviteOrganization] = useState<OrganizationManagementSummary | null>(null);
  const organizationId = useConnection((state) => state.organizationId);
  const selectOrganization = useConnection((state) => state.selectOrganization);
  const acquireRendererOverlay = useUi((state) => state.acquireRendererOverlay);
  const releaseRendererOverlay = useUi((state) => state.releaseRendererOverlay);
  const actions = useDesktopOrganizationActions(inviteOrganization?.organizationId ?? null, onChanged);
  const customers = useFdeCustomers(fdeClient);

  useEffect(() => {
    if (!open && !inviteOrganization) return;
    acquireRendererOverlay();
    return releaseRendererOverlay;
  }, [acquireRendererOverlay, inviteOrganization, open, releaseRendererOverlay]);

  if (organizations.length === 0) return null;

  return (
    <>
      <DropdownMenu.Root open={open} onOpenChange={setOpen}>
        <OrganizationSwitcherView
          organizations={organizations}
          customers={customers}
          organizationId={organizationId}
          onSelect={selectOrganization}
          onOpenSettings={onOpenSettings}
          showSettingsAction={showSettingsAction}
          onOpenInvite={setInviteOrganization}
        />
      </DropdownMenu.Root>
      {inviteOrganization ? (
        <InviteMembersDialog
          organization={inviteOrganization}
          open
          busy={actions.busy}
          onClose={() => setInviteOrganization(null)}
          onSubmit={async (input) => {
            if (await actions.run((client) => client.invite(input.emailAddresses, input.role))) setInviteOrganization(null);
          }}
        />
      ) : null}
    </>
  );
}

const fdeClient = createTeamClient(createFetchTeamTransport({ baseUrl: () => useConnection.getState().platformHost }));
