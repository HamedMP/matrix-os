import { useEffect, useState } from "react";
import type { FdeEngagement, TeamRosterPage } from "@matrix-os/contracts";
import type { TeamClient } from "../team/team-client.js";
import { ProvisionWizard } from "./ProvisionWizard.js";
import { FleetView } from "./FleetView.js";
import { PayerSettings } from "./PayerSettings.js";
import { HandoverDialog } from "./HandoverDialog.js";

/**
 * The provision wizard bound to one customer organization: works out whether the user acts as
 * an FDE (templates come from their home org, badge "As FDE · <home>") or as the customer's
 * own admin (templates from the customer org), and loads the directory for assignments.
 */
type FleetContext = { roster: TeamRosterPage; engagement: FdeEngagement | null } | "loading" | "failed";

function useFleetContext(client: TeamClient, organizationId: string): FleetContext {
  const [context, setContext] = useState<{ roster: TeamRosterPage; engagement: FdeEngagement | null } | "loading" | "failed">("loading");
  // react-doctor-disable-next-line react-doctor/no-fetch-in-effect -- one roster page and the FDE list for this org; stale responses are dropped.
  useEffect(() => {
    let active = true;
    Promise.all([
      client.members.list({ organizationId }),
      client.fde.customers().catch((error: unknown) => {
        console.warn("[fleet] FDE engagements unavailable", error instanceof Error ? error.name : "UnknownError");
        return [] as FdeEngagement[];
      }),
    ]).then(([roster, customers]) => {
      if (active) setContext({ roster, engagement: customers.find((entry) => entry.organizationId === organizationId) ?? null });
    }, (error: unknown) => {
      console.warn("[fleet] provisioning context unavailable", error instanceof Error ? error.name : "UnknownError");
      if (active) setContext("failed");
    });
    return () => { active = false; };
  }, [client, organizationId]);
  return context;
}

function fdeBadgeFor(engagement: FdeEngagement | null): string | undefined {
  return engagement ? `As FDE${engagement.homeOrganizationName ? ` · ${engagement.homeOrganizationName}` : ""}` : undefined;
}

/** Frame 23.5 for one customer org, with "Provision more" back into the wizard and Hand over (23.7) for an active FDE. */
export function FleetViewSurface({ client, organizationId, onProvision }: { client: TeamClient; organizationId: string; onProvision?: () => void }) {
  const context = useFleetContext(client, organizationId);
  const [handingOver, setHandingOver] = useState(false);
  if (context === "loading") return <p role="status" style={{ padding: 24, color: "var(--matrix-muted-fg)" }}>Loading…</p>;
  if (context === "failed") return <p role="alert" style={{ padding: 24 }}>Couldn't open the fleet for this organization.</p>;
  const badge = fdeBadgeFor(context.engagement);
  const activeFde = context.engagement?.state === "active";
  return (
    <>
      <FleetView client={client} organizationId={organizationId} organizationName={context.roster.organization.name}
        {...(badge ? { fdeBadge: badge } : {})} {...(onProvision ? { onProvision } : {})}
        {...(activeFde ? { onHandOver: () => setHandingOver(true) } : {})} />
      {handingOver ? <HandoverDialog client={client} organizationId={organizationId} onClose={() => setHandingOver(false)} /> : null}
    </>
  );
}

export function FleetProvisionSurface({ client, organizationId }: { client: TeamClient; organizationId: string }) {
  const context = useFleetContext(client, organizationId);
  if (context === "loading") return <p role="status" style={{ padding: 24, color: "var(--matrix-muted-fg)" }}>Loading…</p>;
  if (context === "failed") return <p role="alert" style={{ padding: 24 }}>Couldn't open provisioning for this organization.</p>;
  const { roster, engagement } = context;
  return (
    <ProvisionWizard
      client={client}
      organizationId={organizationId}
      organizationName={roster.organization.name}
      templateOwnerOrganizationId={engagement?.homeOrganizationId ?? organizationId}
      {...(engagement ? { fdeBadge: fdeBadgeFor(engagement)! } : {})}
      members={roster.members}
    />
  );
}

/** Frame 23.6 "Who pays" for one customer org. */
export function PayerSettingsSurface({ client, organizationId }: { client: TeamClient; organizationId: string }) {
  const context = useFleetContext(client, organizationId);
  if (context === "loading") return <p role="status" style={{ padding: 24, color: "var(--matrix-muted-fg)" }}>Loading…</p>;
  if (context === "failed") return <p role="alert" style={{ padding: 24 }}>Couldn't open billing for this organization.</p>;
  const { engagement } = context;
  return (
    <PayerSettings
      client={client}
      organizationId={organizationId}
      organizationName={context.roster.organization.name}
      {...(engagement?.homeOrganizationName ? { fdeOrganizationName: engagement.homeOrganizationName } : {})}
      {...(engagement ? { fdeBadge: "Viewing as FDE" } : {})}
    />
  );
}
