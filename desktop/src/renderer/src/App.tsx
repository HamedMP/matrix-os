import "./features/studio-registrations";
import { PreviewPairBanner } from "./features/preview/PreviewPairBanner";
import { DevRunBanner } from "./features/preview/DevRunBanner";
import { NativeWindowAppearance } from "./features/window/use-native-window-appearance";
import { startDesktopProviderCatalogCoordinator } from "./features/chat/provider-catalog-coordinator";
import { NativeChatEventsProvider } from "./features/chat/NativeChatBadge";
import RuntimeCompatibilityGate from "./features/updates/RuntimeCompatibilityGate";
import { MatrixBootScreen } from "@matrix-os/brand";
import { GetStartedAnswersProvider, GettingStartedVisibilityProvider, OnboardingChatSlot } from "@matrix-os/ui";
import * as Tooltip from "@radix-ui/react-tooltip";
import { useEffect } from "react";
import { Toaster } from "sonner";
import FirstRunGate from "./features/first-run/FirstRunGate";
import MissionControl from "./features/mission-control/MissionControl";
import DesktopUpdateExperience from "./features/updates/DesktopUpdateExperience";
import GetStartedHost from "./features/get-started/GetStartedHost";
import OnboardingWidgetHost from "./features/onboarding-widget/OnboardingWidgetHost";
import DesktopMatrixAgentHost from "./features/matrix-agent/DesktopMatrixAgentHost";
import DesktopSupportWidget from "./features/support/DesktopSupportWidget";
import { DesktopDefaultOrganization } from "./features/collaboration/DesktopDefaultOrganization";
import { useAppearance } from "./stores/appearance";
import { useShortcuts } from "./stores/shortcuts";
import { useConnection, wireConnectionEvents } from "./stores/connection";
import { wireDesktopNotificationRouting } from "./lib/notification-routing";
import { wireNativeAppOpening } from "./lib/native-app-opening";
import { SharedAppDeepLinkOpener, wireSharedAppDeepLinks } from "./features/collaboration/shared-app-deep-links";
import { DesktopStudioGalleryGate } from "./features/studio/StudioGallery";
import AgentNotificationHost from "./features/agents/AgentNotificationHost";
import { DesktopAccountEventsGate } from "./features/settings/DesktopAccountEvents";
import { DesktopComputerBindingProvider } from "./features/settings/DesktopComputerBindingProvider";
import { DesktopStudioFlagsBridge, useDesktopStudioGate } from "./features/studio/use-desktop-studio-flags";
import { useClientViewMode } from "./stores/studio/studio-shell";
import { useSessionRejectedNotice } from "./features/signin/use-session-rejected-notice";

export default function App() {
  const scope = useConnection((s) => JSON.stringify([s.platformHost, s.handle, s.runtimeSlot, s.authGeneration, s.status === "signed-out"]));
  const status = useConnection((s) => s.status);
  const studioAvailable = useDesktopStudioGate((state) => state.shell === true);
  const currentView = useClientViewMode(studioAvailable);
  const inlineChromeStatus = status === "signed-in" && currentView !== "studio";
  const chromeStatus = <><DevRunBanner inline={inlineChromeStatus} /><PreviewPairBanner inline={inlineChromeStatus} /></>;
  const refresh = useConnection((s) => s.refresh);
  const loadAppearance = useAppearance((s) => s.load);
  const loadShortcuts = useShortcuts((s) => s.load);

  useEffect(() => wireNativeAppOpening(), []);
  useEffect(() => wireSharedAppDeepLinks(), []);
  useEffect(() => { if (status === "signed-in") return wireDesktopNotificationRouting(); }, [scope, status]);
  useEffect(() => startDesktopProviderCatalogCoordinator(), []);
  // t22n P2: main sends this only while signed in, when the computer keeps refusing a sign-in the platform accepts.
  useSessionRejectedNotice();

  useEffect(() => {
    wireConnectionEvents();
    void refresh();
    // Apply the persisted theme once at boot; tokens.css keeps the first paint
    // on the Matrix palette until this resolves.
    void loadAppearance();
    // Shortcut hints stay hidden until the bindings arrive from main.
    void loadShortcuts();
  }, [loadAppearance, loadShortcuts, refresh]);

  return (
    <DesktopComputerBindingProvider enabled={studioAvailable}>
    <GettingStartedVisibilityProvider scope={scope}>
    <GetStartedAnswersProvider scope={scope}>
    <Tooltip.Provider delayDuration={400} skipDelayDuration={200}>
      <NativeChatEventsProvider>
      <div className="flex h-full flex-col" style={{ background: "var(--bg-app)" }}>
        {!inlineChromeStatus && chromeStatus}
        {status === "loading" ? (
          <MatrixBootScreen label="Connecting to your Matrix computer" />
        ) : status === "signed-out" ? (
          <FirstRunGate />
        ) : (
          <>
            {/* Outside the runtime gate: organizations come from the platform, not the computer. */}
            <DesktopDefaultOrganization />
            <SharedAppDeepLinkOpener />
            <RuntimeCompatibilityGate key={scope}><MissionControl chromeStatus={inlineChromeStatus ? chromeStatus : undefined} /></RuntimeCompatibilityGate>
            <DesktopMatrixAgentHost onboardingContent={<OnboardingChatSlot />} showMinimizedRabbit={currentView !== "studio"} />
          </>
        )}
      </div>
      </NativeChatEventsProvider>
      <GetStartedHost>
        <OnboardingWidgetHost />
      </GetStartedHost>
      <DesktopSupportWidget />
      <DesktopUpdateExperience />
      <DesktopStudioGalleryGate />
      <AgentNotificationHost />
      <DesktopAccountEventsGate />
      <DesktopStudioFlagsBridge />
      <NativeWindowAppearance />
      <Toaster
        position="bottom-right"
        toastOptions={{
          style: {
            background: "var(--bg-overlay)",
            color: "var(--text-primary)",
            border: "1px solid var(--border-default)",
          },
        }}
      />
    </Tooltip.Provider>
    </GetStartedAnswersProvider>
    </GettingStartedVisibilityProvider>
    </DesktopComputerBindingProvider>
  );
}
