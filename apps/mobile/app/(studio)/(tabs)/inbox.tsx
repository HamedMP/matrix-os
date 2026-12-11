import { InboxScreen } from "@/components/inbox/InboxScreen";
import { useInboxContext } from "@/lib/inbox/inbox-context";

export default function InboxTab() {
  const { inbox, computerCount, viewOf } = useInboxContext();
  return <InboxScreen inbox={inbox} computerCount={computerCount} viewOf={viewOf} />;
}
