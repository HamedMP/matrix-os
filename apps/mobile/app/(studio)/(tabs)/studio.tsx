import { View } from "react-native";

import { PushPromptHost } from "@/components/onboarding/PushPromptHost";
import { StudioScreen } from "@/components/studio/StudioScreen";
import { useInboxContext } from "@/lib/inbox/inbox-context";
import { needsYouCount } from "@/lib/inbox/model";
import { allSessions } from "@/lib/studio/sessions";

export default function StudioTab() {
  const { inbox, studio: data } = useInboxContext();
  return (
    <View style={{ flex: 1 }}>
      <StudioScreen data={data} />
      <PushPromptHost agentStarted={allSessions(data.states).some((session) => Boolean(session.agent))} needsYouNow={needsYouCount(inbox.merged) > 0} />
    </View>
  );
}
