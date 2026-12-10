import { useLocalSearchParams, useRouter } from "expo-router";

import { SharedWithMeScreen } from "@/components/team-sharing/SharedWithMeScreen";
import { useSharedWithMe } from "@/lib/team-sharing/use-team-sharing";

/** More › Shared with me (ENG-767 §19, Figma 100.10 frame 2). */
export default function SharedWithMeRoute() {
  const router = useRouter();
  const { added } = useLocalSearchParams<{ added?: string }>();
  const shared = useSharedWithMe();
  const justAdded = added ? shared.groups.flatMap((group) => group.rows).find((row) => row.scopeId === added)?.title ?? null : null;
  return (
    <SharedWithMeScreen
      groups={shared.groups}
      loading={shared.loading}
      failed={shared.failed}
      justAdded={justAdded}
      onRetry={() => void shared.refresh()}
      onOpen={(row, group) => router.push({
        pathname: "/(studio)/shared/[scope]",
        params: { scope: row.scopeId, kind: row.kind, title: row.title, where: `${group.owner} · ${group.computer}` },
      } as never)}
    />
  );
}
