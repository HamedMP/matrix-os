import {
  DEFAULT_ONBOARDING_PREFS,
  OnboardingChatContent,
  OnboardingWidget,
  onboardingPrefsKey,
  readOnboardingPrefs,
  useGettingStartedAutoOpenSuppression,
  useOnboardingWidgetSession,
  useOnboardingWidgetState,
  type OnboardingSettingsSection,
  type OnboardingStoredPrefs,
  type OnboardingWidgetBox,
} from "@matrix-os/ui";
import { useCallback, useMemo, useState } from "react";
import { DESKTOP_Z_INDEX } from "../../design/layering";
import type { ApiClient } from "../../lib/api";
import { createCanonicalChatClient } from "../../lib/canonical-chat-client";
import { useConnection } from "../../stores/connection";
import { useStudioShell } from "../../stores/studio/studio-shell";
import { useUi } from "../../stores/ui";
import { createLegacyGlobalProviderCatalog } from "../chat/canonical-composer-adapter";
import { useChatProviderCatalog } from "../chat/chat-provider-catalog";
import { useIntegrations } from "../integrations/integrations-store";
import { useDesktopMatrixAgentEnabled } from "../matrix-agent/use-desktop-matrix-agent-enabled";
import { useDesktopStudioGate } from "../studio/use-desktop-studio-flags";
import { closeDesktopSupport } from "../support/DesktopSupportWidget";
import { showOnboardingTab as showTab } from "./onboarding-widget-navigation";
import { createDesktopOnboardingChatPort, createDesktopOnboardingRepoSource } from "./onboarding-widget-runner";
import { useDesktopOnboardingAiPort } from "./use-onboarding-ai-connect";
import { useOnboardingAppConnect } from "./use-onboarding-app-connect";
import { useOnboardingOverlayLease } from "./use-onboarding-overlay-lease";
import { useChatMaximized } from "./use-chat-maximized";
import { useOnboardingSupportDock } from "./use-onboarding-support-dock";

const FALLBACK_CATALOG = createLegacyGlobalProviderCatalog({ hasProject: false });

export default function OnboardingWidgetHost() {
  const status = useConnection((state) => state.status);
  const api = useConnection((state) => state.api);
  const handle = useConnection((state) => state.handle);
  const runtimeSlot = useConnection((state) => state.runtimeSlot);
  const studioAvailable = useDesktopStudioGate((state) => state.shell === true);
  const studioActive = useStudioShell((state) => state.hydrated && state.active);
  const inline = useDesktopMatrixAgentEnabled();
  const signedIn = status === "signed-in" && !!api && !!handle;
  useGettingStartedAutoOpenSuppression(signedIn);
  if (!signedIn || (!inline && studioAvailable && studioActive)) return null;
  const prefsKey = onboardingPrefsKey(handle, runtimeSlot);
  return <OnboardingWidgetLoader key={prefsKey} inline={inline} api={api} prefsKey={prefsKey} />;
}

function OnboardingWidgetLoader({ api, prefsKey, inline }: { api: ApiClient; prefsKey: string; inline: boolean }) {
  const [prefs] = useState<OnboardingStoredPrefs>(() => readOnboardingPrefs(prefsKey) ?? DEFAULT_ONBOARDING_PREFS);
  return <OnboardingWidgetSession inline={inline} api={api} prefsKey={prefsKey} initialPrefs={prefs} />;
}

function OnboardingWidgetSession({ api, prefsKey, inline, initialPrefs }: { inline: boolean; api: ApiClient; prefsKey: string; initialPrefs: OnboardingStoredPrefs }) {
  const { state, dispatch, prefs, setPrefs } = useOnboardingWidgetState(initialPrefs);
  const displayName = useConnection((s) => s.displayName);
  const requestSettingsSection = useUi((s) => s.requestSettingsSection);
  const available = useIntegrations((s) => s.available);
  const connections = useIntegrations((s) => s.connections);
  const { catalog, initialLoading } = useChatProviderCatalog(FALLBACK_CATALOG);
  const chatPort = useMemo(() => createDesktopOnboardingChatPort(api, createCanonicalChatClient(api)), [api]);
  const repoSource = useMemo(() => createDesktopOnboardingRepoSource(api), [api]);
  const aiPort = useDesktopOnboardingAiPort(api);
  const appConnect = useOnboardingAppConnect(api, dispatch);

  const openChat = useCallback((chatId: string | null) => {
    showTab(chatId
      ? { kind: "work", title: "Chat", workRoute: "chat", chatId, chatView: "conversation", closable: false }
      : { kind: "work", title: "Chat", workRoute: "chat", chatView: "draft", closable: false });
  }, []);
  const openSettings = useCallback((section: OnboardingSettingsSection) => {
    requestSettingsSection(section);
    showTab({ kind: "settings", title: "Settings" });
  }, [requestSettingsSection]);

  const widget = useOnboardingWidgetSession({
    prefsKey, state, dispatch, prefs, setPrefs, displayName,
    catalog, catalogLoading: initialLoading, chatPort, aiPort, repoSource,
    available, connections, appConnect, openChat, openSettings,
  });

  const chatMaximized = useChatMaximized();
  const [widgetSize, setWidgetSize] = useState<OnboardingWidgetBox | null>(null);
  useOnboardingSupportDock({ size: state.size, position: prefs.position, widgetSize, visible: !inline && !chatMaximized, dispatch, closeSupport: closeDesktopSupport });
  useOnboardingOverlayLease(!inline && state.size !== "bubble" && !chatMaximized);
  if (inline) return <OnboardingChatContent {...widget} />;
  if (chatMaximized) return null;
  return <OnboardingWidget {...widget} zIndex={DESKTOP_Z_INDEX.nativeDesktopTaskbar} onSizeChange={setWidgetSize} />;
}
