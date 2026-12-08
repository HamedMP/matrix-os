import { useEffect, useState } from "react";
import type { FdeEngagement, TeamRosterPage } from "@matrix-os/contracts";
import type { TeamClient } from "../team/team-client.js";
import { ProvisionWizard } from "./ProvisionWizard.js";

/**
 * The provision wizard bound to one customer organization: works out whether the user acts as
 * an FDE (templates come from their home org, badge "As FDE · <home>") or as the customer's
 * own admin (templates from the customer org), and loads the directory for assignments.
 */
export function FleetProvisionSurface({ client, organizationId }: { client: TeamClient; organizationId: string }) {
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

  if (context === "loading") return <p role="status" style={{ padding: 24, color: "var(--matrix-muted-fg)" }}>Loading…</p>;
  if (context === "failed") return <p role="alert" style={{ padding: 24 }}>Couldn't open provisioning for this organization.</p>;
  const { roster, engagement } = context;
  return (
    <ProvisionWizard
      client={client}
      organizationId={organizationId}
      organizationName={roster.organization.name}
      templateOwnerOrganizationId={engagement?.homeOrganizationId ?? organizationId}
      {...(engagement ? { fdeBadge: `As FDE${engagement.homeOrganizationName ? ` · ${engagement.homeOrganizationName}` : ""}` } : {})}
      members={roster.members}
    />
  );
}
