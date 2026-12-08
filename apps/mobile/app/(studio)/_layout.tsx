import { Stack } from "expo-router";
import { useUnistyles } from "react-native-unistyles";

import { MobileClientProvider } from "@/lib/client";
import { InboxProvider } from "@/lib/inbox/inbox-context";

/** Studio v2 mobile shell (spec 2794). Only reached when `studio_v2` and `studio_v2_mobile` are on. */
export default function StudioLayout() {
  const { theme } = useUnistyles();
  return (
    <MobileClientProvider>
    <InboxProvider>
    <Stack screenOptions={{ headerShown: false, contentStyle: { backgroundColor: theme.v2.colors.background } }}>
      <Stack.Screen name="(tabs)" options={{ animation: "fade" }} />
      <Stack.Screen name="session/[computer]/[ref]" />
      <Stack.Screen name="inbox-item/[computer]/[item]" />
      <Stack.Screen name="rabbit/[computer]/[id]" />
      <Stack.Screen name="store/index" />
      <Stack.Screen name="store/[computer]/[id]" />
    </Stack>
    </InboxProvider>
    </MobileClientProvider>
  );
}
