import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useLocalSearchParams, useRouter } from "expo-router";
import { useState } from "react";

import { AgentPageScreen } from "@/components/fleet/AgentPageScreen";
import { FeatureUnsupportedError, useMobileClient } from "@/lib/client";

function first(value: string | string[] | undefined): string {
  return (Array.isArray(value) ? value[0] : value) ?? "";
}

/** M17.6 an agent's page, opened from Needs you or a parent's child card. */
export default function AgentPageRoute() {
  const params = useLocalSearchParams<{ computer?: string | string[]; lineage?: string | string[] }>();
  const computerId = first(params.computer);
  const lineageId = first(params.lineage);
  const router = useRouter();
  const client = useMobileClient();
  const queryClient = useQueryClient();
  const [mentionQuery, setMentionQuery] = useState<string | null>(null);
  const enabled = computerId.length > 0 && lineageId.length > 0;
  const page = useQuery({
    queryKey: ["agent-page", computerId, lineageId],
    queryFn: () => client.computer(computerId).agents.page(lineageId),
    enabled,
    refetchInterval: 15_000,
    retry: (failures, error) => !(error instanceof FeatureUnsupportedError) && failures < 1,
  });
  const mentions = useQuery({
    queryKey: ["agent-mentions", computerId, lineageId, mentionQuery],
    queryFn: () => client.computer(computerId).agents.searchMentions(mentionQuery ?? "", lineageId),
    enabled: enabled && mentionQuery !== null,
  });
  return (
    <AgentPageScreen
      page={page.data}
      error={page.error}
      mentions={mentions.data ?? []}
      onMentionQuery={setMentionQuery}
      onOpenAgent={(child) => router.push(`/agent/${encodeURIComponent(computerId)}/${encodeURIComponent(child)}` as never)}
      onSend={async (text, refs) => {
        await client.computer(computerId).agents.sendOnPage(lineageId, text, refs);
        void queryClient.invalidateQueries({ queryKey: ["agent-page", computerId, lineageId] });
      }}
    />
  );
}
