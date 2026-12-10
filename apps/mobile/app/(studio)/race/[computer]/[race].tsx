import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useLocalSearchParams } from "expo-router";

import { RaceScreen } from "@/components/fleet/RaceScreen";
import { useMobileClient } from "@/lib/client";
import { useInboxContext } from "@/lib/inbox/inbox-context";
import { parseRaceParams } from "@/lib/inbox/routes";

/** M4.7/M4.8 Pick a winner, from a race's Inbox row. */
export default function RaceRoute() {
  const params = useLocalSearchParams<{ computer?: string | string[]; race?: string | string[] }>();
  const parsed = parseRaceParams(params);
  const client = useMobileClient();
  const queryClient = useQueryClient();
  const { inbox } = useInboxContext();
  const key = ["race", parsed?.computerId, parsed?.raceId];
  const race = useQuery({
    queryKey: key,
    queryFn: () => client.computer(parsed!.computerId).agents.races.get(parsed!.raceId),
    enabled: parsed !== null,
    refetchInterval: 5_000,
  });
  return (
    <RaceScreen
      race={race.data}
      error={parsed ? race.error : new Error("Unknown race")}
      onPick={async (entryId) => {
        if (!parsed || !race.data) return;
        queryClient.setQueryData(key, await client.computer(parsed.computerId).agents.races.pick(race.data, entryId));
        void inbox.refresh();
      }}
    />
  );
}
