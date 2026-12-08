import { useIsFocused, useLocalSearchParams } from "expo-router";
import { View } from "react-native";

import { MEmptyState } from "@/components/m/EmptyState";
import { SessionView } from "@/components/session/SessionView";
import { useMobileClient } from "@/lib/client";
import { parseSessionRouteParams, workspaceSiblings } from "@/lib/studio/session-routes";
import { useStudioComputers } from "@/lib/studio/use-studio-computers";
import { twoWordShellSessionName } from "@/lib/shell-session-names";

/** `/session/<computerId>/<terminal ref>`: one session on one computer (spec 2794 M3). */
export default function SessionRoute() {
  const params = useLocalSearchParams<{ computer?: string | string[]; ref?: string | string[] }>();
  const parsed = parseSessionRouteParams(params);
  const client = useMobileClient();
  const data = useStudioComputers();
  // Covered by another screen: the session lets go of the terminal until it is back (mobile guide).
  const focused = useIsFocused();
  if (!parsed) {
    return (
      <View style={{ flex: 1 }}>
        <MEmptyState testID="session-invalid" title="This session link isn't valid" description="Open the session from Studio." />
      </View>
    );
  }
  const computer = data.computers.find((candidate) => candidate.id === parsed.computerId);
  const state = data.states[parsed.computerId];
  const sessions = state?.kind === "ok" ? state.summary.sessions : [];
  const session = sessions.find((candidate) => candidate.id === parsed.sessionId) ?? null;
  return (
    <SessionView
      key={`${parsed.computerId}/${parsed.sessionId}`}
      computerId={parsed.computerId}
      computerLabel={computer?.label ?? "Computer"}
      session={session}
      sessionId={parsed.sessionId}
      siblings={workspaceSiblings(sessions, parsed.sessionId)}
      active={focused}
      onRestart={async () => {
        try {
          // In the ended tab's workspace and folder: a project terminal restarts in its project.
          return await client.computer(parsed.computerId).terminals.restart(parsed.sessionId, session?.name ?? twoWordShellSessionName());
        } catch (error: unknown) {
          console.warn("[session] restart failed", error instanceof Error ? error.name : typeof error);
          return null;
        }
      }}
    />
  );
}
