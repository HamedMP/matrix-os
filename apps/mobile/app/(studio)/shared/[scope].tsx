import { useLocalSearchParams } from "expo-router";
import type { MobileSharedRow } from "@matrix-os/contracts/mobile";

import { SharedItemScreen } from "@/components/team-sharing/SharedWithMeScreen";

const KINDS = new Set<MobileSharedRow["kind"]>(["chat", "terminal", "project", "folder", "file", "app"]);

/**
 * A shared item opened from Shared with me, an incoming link or a restore. Phones read only
 * (§19). The read-only reader mounts only once the owner proves WS-15's signed
 * `read_only_v1` binding; until then this screen fetches nothing and says so. The title and
 * place come from the authorized directory row; a link without them shows a generic label.
 */
export default function SharedItemRoute() {
  const params = useLocalSearchParams<{ scope: string; kind?: string; title?: string; where?: string }>();
  const kind = params.kind && KINDS.has(params.kind as MobileSharedRow["kind"]) ? params.kind as MobileSharedRow["kind"] : "chat";
  return <SharedItemScreen title={params.title ?? "Shared item"} kind={kind} where={params.where ?? ""} reader={null} />;
}
