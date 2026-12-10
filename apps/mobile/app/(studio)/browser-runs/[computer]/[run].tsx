import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useLocalSearchParams } from "expo-router";
import type { MobileBrowserRun } from "@matrix-os/contracts/mobile";

import { BrowserRunScreen } from "@/components/fleet/BrowserRunScreen";
import { useMobileClient } from "@/lib/client";

function first(value: string | string[] | undefined): string {
  return (Array.isArray(value) ? value[0] : value) ?? "";
}

/** One browser run (M16.1–M16.3, M16.6). */
export default function BrowserRunRoute() {
  const params = useLocalSearchParams<{ computer?: string | string[]; run?: string | string[] }>();
  const computerId = first(params.computer);
  const runId = first(params.run);
  const client = useMobileClient();
  const queryClient = useQueryClient();
  const key = ["browser-run", computerId, runId];
  const enabled = computerId.length > 0 && runId.length > 0;
  const run = useQuery({ queryKey: key, queryFn: () => client.computer(computerId).browser.run(runId), enabled, refetchInterval: 5_000 });
  const steps = useQuery({ queryKey: ["browser-steps", computerId, runId], queryFn: () => client.computer(computerId).browser.steps(runId), enabled, refetchInterval: 5_000 });
  const settle = (next: MobileBrowserRun) => {
    queryClient.setQueryData(key, next);
    void queryClient.invalidateQueries({ queryKey: ["browser-runs"] });
  };
  return (
    <BrowserRunScreen
      run={run.data}
      steps={steps.data ?? []}
      error={run.error}
      onDecide={async (decision) => {
        const approval = run.data?.approval;
        if (!approval) return;
        settle(await client.computer(computerId).browser.decide(runId, approval.approvalId, decision));
      }}
      onControl={async (action) => {
        if (!run.data) return;
        settle(await client.computer(computerId).browser.control(run.data, action));
      }}
    />
  );
}
