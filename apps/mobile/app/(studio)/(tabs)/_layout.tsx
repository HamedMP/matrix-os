import { Tabs, type BottomTabBarProps } from "expo-router/tabs";
import { useUnistyles } from "react-native-unistyles";

import { MTabBar } from "@/components/m/TabBar";
import { STUDIO_TABS } from "@/components/m/tabs";
import { useInboxContext } from "@/lib/inbox/inbox-context";
import { needsYouCount } from "@/lib/inbox/model";
import { useReduceMotion } from "@/lib/use-reduce-motion";

function StudioTabBar({ state, emitter, navigateToTab }: BottomTabBarProps) {
  const { inbox } = useInboxContext();
  const focused = state.routes[state.index];
  return (
    <MTabBar
      activeRoute={focused?.name ?? "studio"}
      inboxBadgeCount={needsYouCount(inbox.merged)}
      onTabPress={(name) => {
        const route = state.routes.find((candidate) => candidate.name === name);
        if (!route) return;
        // A tab's own stack pops to its first screen when the active tab is pressed again.
        const event = emitter.emit({ type: "tabPress", target: route.key, canPreventDefault: true });
        if (route.key !== focused?.key && !event.defaultPrevented) navigateToTab(route.key);
      }}
    />
  );
}

export default function StudioTabsLayout() {
  const { theme } = useUnistyles();
  const reduceMotion = useReduceMotion();
  return (
    <Tabs
      tabBar={(props: BottomTabBarProps) => <StudioTabBar {...props} />}
      screenOptions={{
        headerShown: false,
        sceneStyle: { backgroundColor: theme.v2.colors.background },
        animation: reduceMotion ? "fade" : "shift",
      }}
    >
      {STUDIO_TABS.map((tab) => <Tabs.Screen key={tab.route} name={tab.route} />)}
    </Tabs>
  );
}
