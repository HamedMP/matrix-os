"use client";

import { useGettingStartedBlocker } from "@matrix-os/ui";
import type { OpenSettingsTerminal } from "@/lib/provider-settings-identity";
import { useEffect, useEffectEvent, useMemo, useState, type CSSProperties } from "react";
import type { AccountPoolNavigationRequest } from "@matrix-os/ui/ai-accounts";
import type { StudioSettingsOptions } from "@matrix-os/ui/studio";
import { createPortal } from "react-dom";
import { KeyboardIcon, ArrowLeft } from "lucide-react";
import Image from "next/image";
import {
  Bell,
  PaletteIcon,
  UserIcon,
  MessageSquareIcon,
  SparklesIcon,
  ShieldIcon,
  ClockIcon,
  PuzzleIcon,
  MonitorIcon,
  CableIcon,
  CreditCardIcon,
  DownloadIcon,
  UploadIcon,
  UsersIcon,
} from "@/lib/hugeicons";
import { useMobileViewport } from "@/hooks/useMobileViewport";
import { SettingsNavigation } from "./settings/SettingsNavigation";
import { MessagingSection } from "./settings/sections/MessagingSection";
import { AppearanceSection } from "./settings/sections/AppearanceSection";
import { AgentSection } from "./settings/sections/AgentSection";
import { IdentityPersonalitySection } from "./settings/sections/IdentityPersonalitySection";
import { ChannelsSection } from "./settings/sections/ChannelsSection";
import { ConnectAppsSection } from "./settings/sections/ConnectAppsSection";
import { SkillsSection } from "./settings/sections/SkillsSection";
import { CronSection } from "./settings/sections/CronSection";
import { SecuritySection } from "./settings/sections/SecuritySection";
import { PluginsSection } from "./settings/sections/PluginsSection";
import { SystemSection } from "./settings/sections/SystemSection";
import { AiUsageSection } from "./settings/sections/AiUsageSection";
import { ChatImportSection } from "./settings/sections/ChatImportSection";
import { BillingSection } from "./settings/sections/BillingSection";
import { ComputersSection } from "./settings/sections/ComputersSection";
import type { ComputerSetupSelection } from "./settings/sections/BillingPanel";
import { useMatrixBillingAccess } from "@/hooks/useMatrixBillingAccess";
import { UserButton as AccountButton } from "./UserButton";
import { SHELL_Z_INDEX } from "@/lib/shell-layering";
import { platformShellAssetPath } from "@/lib/platform-shell-assets";
import { isSelfHostedRuntime } from "@/lib/self-host-mode";
import { useThemeStyle } from "./window/useThemeStyle";
import {
  designTitleBarContainerStyle,
  resolveTitleBarVariant,
  usesCaptionButtons,
} from "./window/title-bar-variant";
import { DesignCaptionButtons } from "./window/DesignCaptionButtons";
import { DefaultInstallsStep } from "./onboarding/DefaultInstallsStep";
import type { DeveloperToolId } from "./onboarding/developer-tools";
import { guardianBottomInsetPadding } from "./onboarding/guardian-bottom-inset";
import type { TerminalLaunchAction } from "@/lib/terminal-launch";
import OrganizationSection from "./settings/sections/OrganizationSection";
import { NotificationsSection } from "./settings/sections/NotificationsSection";
import { SettingsFrame as StudioSettingsFrame, SettingsPageArea, SettingsRegistryNav, useSettingsFlagReader } from "@matrix-os/ui/settings";
import { ensureShellSettingsPages, HOSTED_ONLY_FLAG } from "./settings/studio-settings-pages";
import { ensureShellUsageSegment } from "./settings/studio-status-usage";
import { shellSettingsFlagSource, useStudioLifecycleEnabled } from "@/lib/billing";

// Studio v2 (spec 2792 LC-11): pages for the shared frame; listed only when the flags are on.
ensureShellSettingsPages();
ensureShellUsageSegment();
import { ViewsPluginsSection } from "./settings/sections/ViewsPluginsSection";
import { ConnectAgentSettingsSection } from "./settings/sections/ConnectAgentSettingsSection";
import { CliSettings, ConnectAgentDisabled } from "@matrix-os/ui/connect-agent";
import { useStudioFlag } from "@/lib/matrix-client";
import { studioPageForSection } from "./settings/settings-page-ids";


const sections = [
  { id: "agents-providers", label: "Agents & providers", icon: SparklesIcon },
  { id: "integrations", label: "Connect Apps", icon: CableIcon },
  { id: "messaging", label: "Messaging", icon: MessageSquareIcon },
  { id: "channels", label: "Channels", icon: MessageSquareIcon },
  { id: "skills", label: "Skills", icon: SparklesIcon },
  { id: "ai-usage", label: "AI usage", icon: SparklesIcon },
  { id: "chat-import", label: "Import chats", icon: UploadIcon },
  { id: "plugins", label: "Plugins", icon: PuzzleIcon },
  { id: "notifications", label: "Notifications", icon: Bell },
  { id: "appearance", label: "Appearance", icon: PaletteIcon },
  { id: "shortcuts", label: "Shortcuts", icon: KeyboardIcon },
  { id: "views-plugins", label: "Views & plugins", icon: PuzzleIcon },
  { id: "connect-agent", label: "Connect your agent", icon: CableIcon },
  { id: "cli", label: "CLI", icon: MonitorIcon },
  { id: "organization", label: "Organization", icon: UsersIcon },
  { id: "identity-personality", label: "Identity & personality", icon: UserIcon },
  { id: "security", label: "Security", icon: ShieldIcon },
  { id: "billing", label: "Billing", icon: CreditCardIcon },
  { id: "computers", label: "Computers", icon: MonitorIcon },
  { id: "cron", label: "Cron", icon: ClockIcon },
  { id: "system", label: "System", icon: MonitorIcon },
] as const;

export type SettingsSectionId = typeof sections[number]["id"];
type SectionId = SettingsSectionId | "default-installs";
type LegacySettingsSectionId = "agent" | "providers";
type SettingsSectionInputId = SectionId | LegacySettingsSectionId;
type SettingsSection = { id: SectionId; label: string; icon: typeof PaletteIcon };

/** For the drift check against settings-page-ids.ts' WEB_SETTINGS_SECTION_IDS (hosts resolve ids there). */
export const SETTINGS_SECTION_IDS: readonly SettingsSectionId[] = sections.map((section) => section.id);

function normalizeSettingsSectionId(section: SettingsSectionInputId): SectionId {
  return section === "agent" || section === "providers" ? "agents-providers" : section;
}

// Sections temporarily hidden from the Settings nav for the paid-beta scope.
// The section components and render branches below are intentionally kept so a
// section can be re-enabled by removing its id here. See AGENTS.md "Deferred work".
const HIDDEN_SECTION_IDS = new Set<SettingsSectionId>([
  "channels",
  "skills",
  "security",
  "cron",
  "plugins",
]);
const visibleSections = sections.filter((section) => !HIDDEN_SECTION_IDS.has(section.id));

function TrafficLights({ onClose, closeDisabled = false }: { onClose: () => void; closeDisabled?: boolean }) {
  return (
    <div className="group/traffic flex items-center gap-1.5">
      <button
        type="button"
        onClick={(e) => {
          e.stopPropagation();
          if (closeDisabled) return;
          onClose();
        }}
        className={`size-3 rounded-full bg-[#ff5f57] flex items-center justify-center transition-colors ${
          closeDisabled ? "cursor-not-allowed opacity-45" : "hover:brightness-90"
        }`}
        aria-label="Close"
        disabled={closeDisabled}
      >
        <span className="text-[8px] leading-none font-bold text-black/0 group-hover/traffic:text-black/60 transition-colors">
          x
        </span>
      </button>
      <button
        type="button"
        className="size-3 rounded-full bg-[#febc2e] flex items-center justify-center hover:brightness-90 transition-colors opacity-50 cursor-default"
        aria-label="Minimize"
        disabled
      >
        <span className="text-[9px] leading-none font-bold text-black/0 group-hover/traffic:text-black/60 transition-colors">
          -
        </span>
      </button>
      <button
        type="button"
        className="size-3 rounded-full bg-[#28c840] flex items-center justify-center hover:brightness-90 transition-colors opacity-50 cursor-default"
        aria-label="Maximize"
        disabled
      />
    </div>
  );
}

function SettingsAccountFooter({ style }: { style?: CSSProperties }) {
  return (
    <section
      aria-label="Account"
      style={style}
      className="sticky bottom-0 z-10 mt-2 flex shrink-0 items-center border-t border-border/40 bg-card/95 px-2 py-2 backdrop-blur sm:static sm:mt-auto sm:bg-transparent sm:px-0 sm:pt-3 sm:backdrop-blur-none"
    >
      <AccountButton variant="settings" />
    </section>
  );
}

interface SettingsProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  defaultSection?: SettingsSectionInputId;
  /** A new explicit link is actionable even while the same panel is open. */
  navigationRequestId?: number;
  navigationOptions?: StudioSettingsOptions;
  consumeNavigationOptions?: (options: StudioSettingsOptions) => void;
  /** The caller named `defaultSection` (even Agents & providers), so an inactive plan does not redirect it to Billing. */
  sectionExplicit?: boolean;
  lockedSection?: SettingsSectionInputId;
  billingActiveOverride?: boolean | null;
  closeDisabled?: boolean;
  billingMode?: "settings" | "provisioning" | "device-setup" | "add-computer";
  onBillingCheckoutIntent?: (selection: ComputerSetupSelection) => boolean | void;
  onBillingCheckoutNavigate?: (url: string) => void;
  billingCheckoutReturnPath?: string;
  billingCheckoutRuntimeSlot?: string;
  onboardingDefaultInstalls?: {
    onBuild: (tools: DeveloperToolId[]) => void;
    loading: boolean;
    error: string | null;
    collectAcquisitionSource?: boolean;
    onAcquisitionSourceAnswered?: () => void;
    freePlan?: boolean;
  };
  onOpenAgentTerminal?: (action: TerminalLaunchAction) => void;
  onOpenProviderTerminalSession?: OpenSettingsTerminal;
  onOpenGithubDisconnectTerminal?: (sessionId: string) => void;
  onOpenImportedChat?: (chatId: string) => void;
  /**
   * Web Studio (Figma 3g.1 `3048:9886`): Settings takes over Studio's sidebar ("Back to app" + nav) and main pane
   * (breadcrumb + ×) instead of floating a window. Onboarding, locked billing and Web Mobile keep the window.
   */
  studioSlots?: { sidebar: HTMLElement | null; main: HTMLElement | null };
}

export function Settings({
  ...props
}: SettingsProps) {
  if (isSelfHostedRuntime()) {
    return <SettingsFrame {...props} billingActive={true} showBillingSection={false} />;
  }
  return <ManagedSettings {...props} />;
}

function ManagedSettings(props: SettingsProps) {
  const matrixBilling = useMatrixBillingAccess();
  const billingActive =
    props.billingActiveOverride !== undefined
      ? props.billingActiveOverride
      : matrixBilling.active;

  return <SettingsFrame {...props} billingActive={billingActive} showBillingSection />;
}

interface SettingsFrameProps extends SettingsProps {
  billingActive: boolean | null;
  showBillingSection: boolean;
}

function SettingsFrame({
  open,
  onOpenChange,
  defaultSection = "agents-providers",
  navigationRequestId = 0,
  navigationOptions,
  consumeNavigationOptions,
  sectionExplicit = false,
  lockedSection,
  closeDisabled = false,
  billingMode = "settings",
  onBillingCheckoutIntent,
  onBillingCheckoutNavigate,
  billingCheckoutReturnPath,
  billingCheckoutRuntimeSlot,
  onboardingDefaultInstalls,
  onOpenProviderTerminalSession,
  onOpenGithubDisconnectTerminal,
  onOpenImportedChat,
  billingActive,
  showBillingSection,
  studioSlots,
}: SettingsFrameProps) {
  const studioLifecycle = useStudioLifecycleEnabled();
  const onboardingMode = onboardingDefaultInstalls !== undefined;
  const mobile=useMobileViewport();
  const canonicalDefaultSection = normalizeSettingsSectionId(defaultSection);
  const canonicalLockedSection = lockedSection === undefined
    ? undefined
    : normalizeSettingsSectionId(lockedSection);
  // Self-hosted frames have no managed account: Billing and Organization are
  // hosted-only and their sections read Clerk, which is absent there.
  const hostedOnlySection = (section: SectionId | undefined) =>
    !showBillingSection && (section === "billing" || section === "organization");
  const resolvedDefaultSection = onboardingMode
    ? "default-installs"
    : hostedOnlySection(canonicalDefaultSection)
      ? "agents-providers"
      : canonicalDefaultSection;
  const resolvedLockedSection = hostedOnlySection(canonicalLockedSection)
    ? undefined
    : canonicalLockedSection;
  const setupBackdrop = onboardingMode
    || (resolvedLockedSection === "billing" && billingMode !== "settings");
  // Onboarding and billing setup may show the Guardian tip at the bottom edge
  // on narrow screens; pad the scroll areas so their actions scroll above it.
  const setupInsetStyle = setupBackdrop ? { paddingBottom: guardianBottomInsetPadding() } : undefined;
  // BillingGate uses lockedSection for setup admission. Inactive billing only
  // redirects a generic opening; an explicit Settings link such as the owner
  // write-approval pill must keep its destination.
  const openingSection = resolvedLockedSection ?? (
    showBillingSection && billingActive === false && resolvedDefaultSection === "agents-providers" && !sectionExplicit
      ? "billing"
      : resolvedDefaultSection
  );
  const [mobileDetail, setMobileDetail] = useState(openingSection !== "appearance");
  const showMobileAccountFooter = mobile && mobileDetail
    && (Boolean(resolvedLockedSection) || onboardingMode || closeDisabled);
  const viewsPluginsEnabled = useStudioFlag("studio_v2_api");
  // Connect your agent stays listed for Studio v2 owners while the API is off, to show why (E14).
  const studioEnabled = useStudioFlag("studio_v2");
  const flaggedSections = viewsPluginsEnabled ? visibleSections : visibleSections.filter((section) =>
    section.id !== "shortcuts" && section.id !== "views-plugins" && section.id !== "cli" && (section.id !== "connect-agent" || studioEnabled));
  const standardFrameSections: SettingsSection[] = showBillingSection
    ? flaggedSections
    : flaggedSections.filter((section) => section.id !== "billing" && section.id !== "organization");
  const frameVisibleSections: SettingsSection[] = onboardingMode
    ? standardFrameSections.reduce<SettingsSection[]>((result, section) => {
        result.push(section);
        if (section.id === "billing") {
          result.push({ id: "default-installs", label: "Default installs", icon: DownloadIcon });
        }
        return result;
      }, [])
    : standardFrameSections;
  const [activeSection, setActiveSection] = useState<SectionId>(openingSection);
  // Studio v2 frame: registered pages only. Onboarding and locked billing keep today's frame.
  const studioFrame = studioLifecycle && !onboardingMode && !resolvedLockedSection;
  // Fail closed (WS-7): hosted-only pages follow this runtime; every other page flag needs capability AND PostHog.
  const hostFlags = useMemo(() => ({ [HOSTED_ONLY_FLAG]: showBillingSection }), [showBillingSection]);
  const settingsFlagOn = useSettingsFlagReader({ source: shellSettingsFlagSource(), raw: process.env.NEXT_PUBLIC_MATRIX_FLAGS, local: hostFlags });
  // Studio's registry names two pages differently from the classic sections (computers → runtime, ai-usage → usage).
  const openingStudioPage = studioPageForSection(openingSection);
  const [studioSection, setStudioSection] = useState<string>(openingStudioPage);
  // Tracks prior open/link state so section adjustment below can detect an
  // explicit navigation request. Uses the React-documented "store previous
  // prop in state" pattern (state, not a ref): reading/writing a ref during
  // render is exactly what React Compiler cannot optimize, whereas a guarded
  // setState during render is the supported pattern.
  // react-doctor-disable-next-line react-doctor/no-derived-useState -- transition tracker for prior open/link state so the guarded render-time adjustment detects a new request
  // react-doctor-disable-next-line react-doctor/rerender-state-only-in-handlers -- intentionally state, not a ref: it IS read during render (in `justOpened` below) to drive the adjustment; the rule's "use useRef" advice would force ref reads/writes during render, which React Compiler flags as unoptimizable
  const [previousNavigation, setPreviousNavigation] = useState({ open, requestId: navigationRequestId });
  // Delayed unmount so the exit animation has time to play. `visible`
  // flips one frame after mount so the enter transition has a distinct
  // "from" state to animate out of. Same pattern as VocalPanel.
  // react-doctor-disable-next-line react-doctor/no-derived-useState -- not a mirror of `open`: `mounted` stays true through the ~320ms exit window after `open` flips to false so the close animation can play, then unmounts via the timer below
  const [mounted, setMounted] = useState(open);
  const [visible, setVisible] = useState(false);
  const themeStyle = useThemeStyle();

  // react-doctor-disable-next-line react-doctor/no-cascading-set-state -- delayed-unmount animation primitive: mount immediately on open, defer visible/unmount via timers so the enter/exit transitions can play; these setStates are timer-sequenced, not a cascade
  useEffect(() => {
    if (open) {
      // react-doctor-disable-next-line react-hooks-js/set-state-in-effect -- mount synchronously when opened so the panel exists before the enter transition; cannot be derived because the exit window is timer-driven
      setMounted(true);
      const t = setTimeout(() => setVisible(true), 20);
      return () => clearTimeout(t);
    }
    // react-doctor-disable-next-line react-doctor/no-adjust-state-on-prop-change -- delayed-unmount animation primitive: when `open` flips false we start the fade-out by clearing `visible` here, then unmount via the timer below; the visible/mounted split is intentional, not duplicated prop state
    setVisible(false);
    const t = setTimeout(() => setMounted(false), 320);
    return () => clearTimeout(t);
  }, [open]);

  const onEscape = useEffectEvent(() => onOpenChange(false));
  useEffect(() => {
    if (!open) return;
    function handleKeyDown(e: KeyboardEvent) {
      if (e.key === "Escape") {
        onEscape();
      }
    }
    window.addEventListener("keydown", handleKeyDown);
    return () => window.removeEventListener("keydown", handleKeyDown);
  }, [open]);

  // Adjust the active section during render (not in an effect) when the
  // relevant props change. Doing this in render avoids the extra commit with
  // stale UI that an effect would cause. Each branch is guarded by an equality
  // check so the setState only fires on an actual transition, never looping.
  // `activeSection` is still genuine interactive state — the nav buttons mutate
  // it — so it cannot be a pure render-time derivation.
  const justOpened = open && !previousNavigation.open;
  const sectionRequested = navigationRequestId !== previousNavigation.requestId;
  if (open !== previousNavigation.open || sectionRequested) setPreviousNavigation({ open, requestId: navigationRequestId });
  if (open && resolvedLockedSection) {
    if (activeSection !== resolvedLockedSection) setActiveSection(resolvedLockedSection);
    if (!mobileDetail) setMobileDetail(true);
  } else if (open && (justOpened || sectionRequested)) {
    setMobileDetail(openingSection !== "appearance");
    if (activeSection !== openingSection) setActiveSection(openingSection);
    if (studioSection !== openingStudioPage) setStudioSection(openingStudioPage);
  } else if (!open) {
    if (activeSection !== resolvedDefaultSection) setActiveSection(resolvedDefaultSection);
  }

  useGettingStartedBlocker(open || mounted);

  const poolRequest = useMemo<AccountPoolNavigationRequest | null>(() => {
    if (!open || !navigationOptions?.pool || !consumeNavigationOptions) return null;
    return { pool: navigationOptions.pool, consume: () => consumeNavigationOptions(navigationOptions) };
  }, [open, navigationOptions, consumeNavigationOptions]);
  const studioContext = {
    open, mobile, billingActive, billingMode,
    poolRequest,
    onBillingCheckoutIntent, onBillingCheckoutNavigate, billingCheckoutReturnPath, billingCheckoutRuntimeSlot,
    onOpenProviderTerminalSession, onOpenGithubDisconnectTerminal, onOpenImportedChat,
  };
  if (studioFrame && !mobile && studioSlots) {
    // Studio owns the slots; they mount with Settings, so wait for both (no window, no exit animation).
    if (!open || !studioSlots.sidebar || !studioSlots.main) return null;
    const close = () => { if (!closeDisabled) onOpenChange(false); };
    return (
      <>
        {createPortal(
          <div className="st-settings-sidebar">
            <button type="button" className="st-settings-back" onClick={close}>
              <ArrowLeft aria-hidden strokeWidth={1.75} />
              Back to app
            </button>
            <SettingsRegistryNav activeId={studioSection} onNavigate={setStudioSection} flagOn={settingsFlagOn} studioSearch />
          </div>,
          studioSlots.sidebar,
        )}
        {createPortal(
          <SettingsPageArea activeId={studioSection} context={studioContext} flagOn={settingsFlagOn} onClose={close} onNavigate={setStudioSection} />,
          studioSlots.main,
        )}
      </>
    );
  }

  if (!mounted) return null;

  const titleBarVariant = resolveTitleBarVariant(themeStyle);
  const transitionEase = "cubic-bezier(0.22, 1, 0.36, 1)";
  return (
    <div className="fixed inset-0" style={{ zIndex: SHELL_Z_INDEX.settings }}>
      {setupBackdrop ? (
        <Image
          src={platformShellAssetPath("/wallpapers/matrix-dusk.webp")}
          alt=""
          fill
          priority
          unoptimized
          data-testid="onboarding-shell-backdrop"
          className="pointer-events-none select-none object-cover"
        />
      ) : null}
      <button
        type="button"
        aria-label="Close settings"
        disabled={closeDisabled}
        className={`absolute inset-0 cursor-default ${
          onboardingMode ? "bg-black/20 backdrop-blur-[5px]" : "bg-black/30 backdrop-blur-xl"
        }`}
        style={{
          opacity: visible ? 1 : 0,
          transition: `opacity 300ms ${transitionEase}`,
        }}
        onClick={(e) => {
          if (!closeDisabled && e.target === e.currentTarget) onOpenChange(false);
        }}
      />

      <div className="pointer-events-none relative z-10 flex h-full items-center justify-center overflow-hidden sm:p-4">
        <div
          className={mobile
            ? "pointer-events-auto flex h-[100dvh] w-screen flex-col overflow-hidden bg-card shadow-2xl"
            : `pointer-events-auto flex h-[100dvh] w-screen max-w-none flex-col overflow-hidden rounded-none bg-card/95 shadow-2xl backdrop-blur-xl sm:h-[90vh] sm:max-h-[90vh] sm:w-[94vw] sm:max-w-[94vw] sm:rounded-2xl xl:w-[1180px] ${setupBackdrop ? "xl:h-[800px]" : "xl:h-[760px]"}`}
          style={{
            opacity: visible ? 1 : 0,
            transform: visible ? "scale(1) translateY(0)" : "scale(0.96) translateY(8px)",
            transition: `opacity 320ms ${transitionEase}, transform 320ms ${transitionEase}`,
          }}
        >
          <header
            className="flex items-center gap-3 px-4 py-3 border-b border-border/40 select-none"
            style={designTitleBarContainerStyle(titleBarVariant)}
          >
            {mobile && studioFrame ? <>
              {/* The shared frame owns page navigation on Web Mobile; the header only closes. */}
              <h1 className="flex-1 text-base font-semibold">Settings</h1>
              <button type="button" className="min-h-11 min-w-11 text-sm" disabled={closeDisabled} aria-label="Done with settings" onClick={()=>onOpenChange(false)}>Done</button>
            </> : mobile ? <>
              <button type="button" className="min-h-11 min-w-11 text-sm" aria-label={mobileDetail && !resolvedLockedSection && !onboardingMode ? 'Back to settings' : 'Close settings'} disabled={closeDisabled}
                onClick={()=>{if(mobileDetail && !resolvedLockedSection && !onboardingMode)setMobileDetail(false);else onOpenChange(false);}}>{mobileDetail && !resolvedLockedSection && !onboardingMode ? '← Back' : 'Close'}</button>
              <h1 className="flex-1 text-center text-base font-semibold">{mobileDetail ? frameVisibleSections.find(section=>section.id===activeSection)?.label ?? 'Settings' : 'Settings'}</h1>
              <button type="button" className="min-h-11 min-w-11 text-sm" disabled={closeDisabled} aria-label="Done with settings" onClick={()=>onOpenChange(false)}>Done</button>
            </> : usesCaptionButtons(titleBarVariant) ? (
              <>
                <h1 className="text-xs font-medium flex-1">Settings</h1>
                <DesignCaptionButtons
                  variant={titleBarVariant}
                  onClose={() => onOpenChange(false)}
                  closeDisabled={closeDisabled}
                />
              </>
            ) : (
              <>
                <TrafficLights closeDisabled={closeDisabled} onClose={() => onOpenChange(false)} />
                <h1 className="text-xs font-medium text-center flex-1">Settings</h1>
                <div className="w-[42px]" />
              </>
            )}
          </header>

          {studioFrame ? (
            <div className="min-h-0 flex-1">
              <StudioSettingsFrame
                activeId={studioSection}
                onNavigate={setStudioSection}
                flagOn={settingsFlagOn}
                navFooter={<SettingsAccountFooter />}
                context={studioContext}
              />
            </div>
          ) : (
          <div className={`flex min-h-0 flex-1 ${mobile ? "flex-col" : "flex-row"}`}>
            <aside hidden={mobile && mobileDetail} className={mobile ? 'min-h-0 flex-1 overflow-y-auto bg-card' : 'flex w-full shrink-0 flex-col border-b border-sidebar-border bg-sidebar text-sidebar-foreground p-2 sm:w-52 sm:border-b-0 sm:border-r'}
              style={setupBackdrop ? { paddingBottom: guardianBottomInsetPadding(mobile ? "0px" : "0.5rem") } : undefined}>
              <SettingsNavigation sections={frameVisibleSections} activeSection={activeSection} mobile={mobile} onboarding={onboardingMode} freePlan={onboardingDefaultInstalls?.freePlan === true} lockedSection={resolvedLockedSection}
                onSelect={id=>{setActiveSection(id as SectionId);setMobileDetail(true);}} />
              {!showMobileAccountFooter && <SettingsAccountFooter />}
            </aside>

            <main hidden={mobile && !mobileDetail} className="min-h-0 min-w-0 flex-1 overflow-y-auto overscroll-contain" style={setupInsetStyle}>
              {activeSection === "notifications" && <NotificationsSection mobile={mobile} />}
              {activeSection === "appearance" && <div className="mx-auto max-w-2xl p-6"><AppearanceSection /></div>}
              {activeSection === "views-plugins" && <ViewsPluginsSection />}
              {activeSection === "connect-agent" && (viewsPluginsEnabled ? <ConnectAgentSettingsSection /> : <ConnectAgentDisabled />)}
              {activeSection === "cli" && <div className="mx-auto max-w-2xl p-6"><CliSettings /></div>}
              {showBillingSection && activeSection === "organization" && <OrganizationSection />}
              {activeSection === "agents-providers" && (
                <AgentSection automaticCreditRefreshEnabled={open} onOpenTerminal={onOpenProviderTerminalSession} />
              )}
              {activeSection === "identity-personality" && <IdentityPersonalitySection />}
              {activeSection === "messaging" && <MessagingSection />}
              {activeSection === "channels" && <ChannelsSection />}
              {activeSection === "integrations" && (
                <ConnectAppsSection active={open} onOpenGithubDisconnectTerminal={onOpenGithubDisconnectTerminal} />
              )}
              {activeSection === "skills" && <SkillsSection />}
              {activeSection === "ai-usage" && <AiUsageSection />}
              {activeSection === "chat-import" && <ChatImportSection onOpenChat={onOpenImportedChat} />}
              {activeSection === "cron" && <CronSection />}
              {activeSection === "security" && <SecuritySection />}
              {showBillingSection && activeSection === "billing" && (
                <BillingSection
                  mode={billingMode}
                  onCheckoutIntent={onBillingCheckoutIntent}
                  onCheckoutNavigate={onBillingCheckoutNavigate}
                  checkoutReturnPath={billingCheckoutReturnPath}
                  checkoutRuntimeSlot={billingCheckoutRuntimeSlot}
                />
              )}
              {activeSection === "default-installs" && onboardingDefaultInstalls ? (
                <DefaultInstallsStep {...onboardingDefaultInstalls} />
              ) : null}
              {activeSection === "plugins" && <PluginsSection />}
              {activeSection === "computers" && <ComputersSection />}
              {activeSection === "system" && <SystemSection billingActive={billingActive !== false} />}
            </main>
            {showMobileAccountFooter && (
              // Outside the padded scroll areas, so lift it above the Guardian tip itself.
              <SettingsAccountFooter style={setupBackdrop ? { marginBottom: guardianBottomInsetPadding() } : undefined} />
            )}
          </div>
          )}
        </div>
      </div>
    </div>
  );
}
