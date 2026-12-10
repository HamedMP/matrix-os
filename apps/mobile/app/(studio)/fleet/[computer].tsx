import { useQuery } from "@tanstack/react-query";
import { useLocalSearchParams } from "expo-router";

import { FleetScreen } from "@/components/fleet/FleetScreen";
import { FeatureUnsupportedError, useMobileClient } from "@/lib/client";
import { useStudioComputers } from "@/lib/studio/use-studio-computers";

function first(value: string | string[] | undefined): string | undefined {
  return Array.isArray(value) ? value[0] : value;
}

/** M17.2 Fleet, read from the computer that serves mission control (opened from the Needs you fleet strip). */
export default function FleetRoute() {
  const params = useLocalSearchParams<{ computer?: string | string[] }>();
  const computerId = first(params.computer) ?? "";
  const client = useMobileClient();
  const studio = useStudioComputers();
  const fleet = useQuery({
    queryKey: ["fleet", computerId],
    queryFn: () => client.computer(computerId).agents.fleet(),
    enabled: computerId.length > 0,
    refetchInterval: 30_000,
    retry: (failures, error) => !(error instanceof FeatureUnsupportedError) && failures < 1,
  });
  const label = studio.computers.find((computer) => computer.id === computerId)?.label ?? "this computer";
  // M17.3 Move joins in the next slice; until then the screen shows no Move button.
  return <FleetScreen computerLabel={label} data={fleet.data} error={fleet.error} onRefresh={() => void fleet.refetch()} />;
}
