import { useEffect, useState } from "react";
import type { FdeCustomerSummary } from "./org-switcher-model.js";
import type { TeamClient } from "./team-client.js";

/**
 * Customer orgs the signed-in user serves as an FDE (spec 2789 D1), for the switcher's
 * "Customers · as FDE" group. A closed `fde_fleets` gate (503) or a failure is an empty
 * list, so the group stays hidden rather than showing an error inside the switcher.
 */
export function useFdeCustomers(client: TeamClient | null, refreshKey = 0): FdeCustomerSummary[] {
  const [customers, setCustomers] = useState<FdeCustomerSummary[]>([]);
  // react-doctor-disable-next-line react-doctor/no-fetch-in-effect -- account-scoped platform read for the switcher; stale responses are dropped.
  useEffect(() => {
    if (!client) return;
    let active = true;
    client.fde.customers()
      .then((list) => {
        if (!active) return;
        setCustomers(list.map((entry) => ({
          organizationId: entry.organizationId,
          name: entry.organizationName,
          state: entry.state === "invited" ? "invited" : "active",
          computerCount: entry.computerCount,
        })));
      })
      .catch((error: unknown) => {
        console.warn("[team] FDE customers unavailable", error instanceof Error ? error.name : "UnknownError");
        if (active) setCustomers([]);
      });
    return () => { active = false; };
  }, [client, refreshKey]);
  return customers;
}
