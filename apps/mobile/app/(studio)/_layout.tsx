import { Redirect, Stack } from "expo-router";
import { useUnistyles } from "react-native-unistyles";

import { useGateway } from "@/app/_layout";
import { MobileClientProvider } from "@/lib/client";
import { InboxProvider } from "@/lib/inbox/inbox-context";
import { LEGACY_SHELL_HREF } from "@/lib/studio/shell-href";
import { useStudioV2Mobile } from "@/lib/ws17-flags";

/** Studio v2 mobile shell (spec 2794). A direct link with its flags off lands in today's shell. */
export default function StudioLayout() {
  const { theme } = useUnistyles();
  const enabled = useStudioV2Mobile();
  const { gateway } = useGateway();
  if (enabled === null) return null;
  if (!enabled) return <Redirect href={LEGACY_SHELL_HREF as never} />;
  return (
    <MobileClientProvider liveConnection={gateway}>
    <InboxProvider>
    <Stack screenOptions={{ headerShown: false, contentStyle: { backgroundColor: theme.v2.colors.background } }}>
      <Stack.Screen name="(tabs)" options={{ animation: "fade" }} />
      <Stack.Screen name="session/[computer]/[ref]" />
      <Stack.Screen name="inbox-item/[computer]/[item]" />
      <Stack.Screen name="rabbit/[computer]/[id]" />
      <Stack.Screen name="fleet/[computer]" />
      <Stack.Screen name="agent/[computer]/[lineage]" />
      <Stack.Screen name="browser-runs/index" />
      <Stack.Screen name="browser-runs/[computer]/[run]" />
      <Stack.Screen name="academy" />
      <Stack.Screen name="shared/index" />
      <Stack.Screen name="shared/[scope]" />
      <Stack.Screen name="store/index" />
      <Stack.Screen name="store/[computer]/[id]" />
    </Stack>
    </InboxProvider>
    </MobileClientProvider>
  );
}
