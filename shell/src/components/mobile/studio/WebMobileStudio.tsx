"use client";

import { useEffect, useState } from "react";
import { allSessions, needsYouCount, type MergedInboxItem, type StudioComputer, type StudioSession } from "@matrix-os/contracts/mobile";

import { TerminalApp } from "@/components/terminal/TerminalApp";
import { parseTerminalRefKey } from "@/components/terminal/terminal-session-id";
import { getGatewayUrl } from "@/lib/gateway";
import { useChatContext } from "@/stores/chat-context";
import { useMobileShellStore } from "@/stores/mobile-shell-store";
import { MobileChatApp } from "../MobileChatApp";
import { WebMobileTabBar } from "../m/TabBar";
import { BackGlyph } from "../m/icons";
import { InboxTab } from "./InboxTab";
import { BrainTab } from "./ReachTabs";
import { RabbitsTab } from "./WebRabbitsTab";
import { StudioTab } from "./StudioTab";
import { useWebDecide, useWebMobileData } from "./use-web-mobile-data";
import { WebMobileMoreTab } from "./WebMobileMoreTab";
import { WEB_MOBILE_TAB_BAR_HEIGHT_PX, WebMobileOverlays } from "./web-mobile-overlays";
import { isThisComputer } from "./web-mobile-data";
import { useWebNewSession } from "./use-web-new-session";
import { WebNewSessionSheet } from "./WebNewSessionSheet";
import { WebSessionAgents } from "./WebSessionAgents";
import { PairComputer } from "./PairComputer";
import { WebPushPrePrompt } from "../web-push/WebPushPrePrompt";

function useNow(intervalMs: number): number {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), intervalMs);
    return () => clearInterval(timer);
  }, [intervalMs]);
  return now;
}

const SESSION_PARAM = "mobileSession";
/**
 * The Studio session view's own terminal layout record (window-layouts/<id>);
 * the gateway accepts `term-layout_<32 hex>` ids. Fixed, so the phone view reuses one record.
 */
export const WEB_MOBILE_TERMINAL_LAYOUT = "term-layout_7765622d6d6f62696c652d7374756469";

/** The open session full screen, titled by its name (copy pass visual-copy-mobile #3). */
function WebMobileSessionScreen({ openSession, sessions, computerLabel, onBack, agents }: {
  openSession: string;
  sessions: readonly StudioSession[];
  /** The computer the session runs on: this page's own. */
  computerLabel: string;
  onBack: () => void;
  /** M3.7–M3.10 on this page's own computer; left out while it is not known. */
  agents?: {
    computer: StudioComputer;
    needsYou: readonly MergedInboxItem[];
    decisions: ReturnType<typeof useWebDecide>;
    now: number;
    onOpenChild: (computerId: string, sessionRef: string) => void;
  };
}) {
  const sessionId = openSession.slice(openSession.indexOf("/") + 1);
  const listed = sessions.find((session) => session.id === sessionId);
  const title = listed ? (listed.agent ? `${listed.name} · ${listed.agent}` : listed.name) : "Terminal";
  return (
    <div className="flex h-full min-h-0 flex-col bg-background">
      {/* M3.1 `3218:190225`: "‹ Studio", the session's name and agent, and the computer it runs on. */}
      <div className="grid grid-cols-[auto_1fr_auto] items-center gap-2 px-2 pt-[max(env(safe-area-inset-top),8px)]">
        <button type="button" aria-label="Back to Studio" onClick={onBack} className="flex min-h-11 items-center gap-1 px-1 text-base">
          <BackGlyph className="size-5" aria-hidden />
          Studio
        </button>
        <div className="min-w-0 text-center">
          <h1 className="truncate text-base font-semibold">{title}</h1>
          <p data-testid="web-session-subtitle" className="truncate text-xs text-muted-foreground">{computerLabel}</p>
        </div>
        {/* Keeps the title centred against the back button. */}
        <span aria-hidden className="w-16" />
      </div>
      {agents ? <WebSessionAgents key={sessionId} sessionId={sessionId} name={listed?.name ?? "agent"} {...agents} /> : null}
      <div className="min-h-0 flex-1">
        {/* Its own durable layout: never the user's saved layout, and never ephemeral (an ephemeral terminal deletes its tabs on close, ending the session). */}
        {/* D45: the phone opens a session watching; Take control asks for the writer lease. */}
        <TerminalApp key={sessionId} mobile ownership="observe-first" initialSessionId={sessionId} layoutId={WEB_MOBILE_TERMINAL_LAYOUT} />
      </div>
    </div>
  );
}

// The tab bar's height plus an 8 px gap: what floating shell sheets (the install prompt) sit above.
const BOTTOM_CHROME = `${WEB_MOBILE_TAB_BAR_HEIGHT_PX + 8}px`;

/** While the tab bar shows, tells page-wide floating sheets to clear it (`--mx-bottom-chrome`). */
function useBottomChrome(tabBarShown: boolean) {
  useEffect(() => {
    if (!tabBarShown) return;
    const root = document.documentElement;
    root.style.setProperty("--mx-bottom-chrome", BOTTOM_CHROME);
    return () => {
      root.style.removeProperty("--mx-bottom-chrome");
    };
  }, [tabBarShown]);
}

/** M5 Chat on Web Mobile, full screen inside Studio with "‹ Studio" back. */
function WebMobileChatScreen({ onBack, onOpenSharedApp }: { onBack: () => void; onOpenSharedApp: () => void }) {
  return (
    <div className="flex h-full min-h-0 flex-col bg-background" data-testid="web-mobile-chat">
      <div className="flex items-center gap-1 px-2 pt-[max(env(safe-area-inset-top),8px)]">
        <button type="button" aria-label="Back to Studio" onClick={onBack} className="flex min-h-11 items-center gap-1 px-2 text-base">
          <BackGlyph className="size-5" aria-hidden />
          Studio
        </button>
      </div>
      <div className="min-h-0 flex-1">
        <MobileChatApp visible onOpenSharedApp={onOpenSharedApp} />
      </div>
    </div>
  );
}

/**
 * Web Mobile Studio v2 (spec 2794 A6): Studio, Inbox, Rabbits, Brain and More,
 * on the same model as Native Mobile. Only behind `studio_v2` + `studio_v2_mobile`.
 */
export function WebMobileStudio({ onClassic }: { onClassic: () => void }) {
  const now = useNow(1_000);
  const data = useWebMobileData(now);
  const decisions = useWebDecide(data.computers, () => void data.refresh());
  const tab = useMobileShellStore((state) => state.tab);
  const setTab = useMobileShellStore((state) => state.setTab);
  const openSession = useMobileShellStore((state) => state.openSession);
  const openSessionView = useMobileShellStore((state) => state.openSessionView);
  const gateway = getGatewayUrl();

  // A session tapped in another computer's Studio arrives as ?mobileSession=<workspace:tab>
  // on this computer's page: open it here, then drop the parameter so a reload does not reopen it.
  useEffect(() => {
    const url = new URL(window.location.href);
    const ref = url.searchParams.get(SESSION_PARAM);
    if (ref === null) return;
    url.searchParams.delete(SESSION_PARAM);
    window.history.replaceState(window.history.state, "", url.toString());
    // Only a reference the terminal accepts: anything else would open a blank terminal.
    if (parseTerminalRefKey(ref)) openSessionView(`here/${ref}`);
  }, [openSessionView]);

  const openRef = (computerId: string, sessionRef: string) => {
    const computer = data.computers.find((candidate) => candidate.id === computerId);
    if (!computer) return;
    // This page talks to its own computer's terminals; another computer opens in its own page, at the session.
    if (isThisComputer(computer, gateway)) {
      openSessionView(`${computerId}/${sessionRef}`);
    } else {
      const target = new URL(computer.baseUrl);
      target.searchParams.set(SESSION_PARAM, sessionRef);
      window.location.assign(target.toString());
    }
  };
  const open = (session: StudioSession) => openRef(session.computerId, session.id);

  // M5: Chat opens in place, inside Studio, on the same shared chat the classic launcher draws.
  const chat = useChatContext();
  const [chatOpen, setChatOpen] = useState(false);
  const [pairing, setPairing] = useState(false);
  // M2.1 "+" opens M2.11: a new agent, terminal or chat on this page's own computer, opened in place.
  const thisComputerLabel = data.computers.find((computer) => isThisComputer(computer, gateway))?.label ?? "this computer";
  const newSession = useWebNewSession({
    gatewayUrl: gateway,
    computerLabel: thisComputerLabel,
    openSession: openSessionView,
    openChat: () => {
      void chat?.newChat(undefined);
      setChatOpen(true);
    },
    refresh: () => void data.refresh(),
  });

  const thisComputer = data.computers.find((computer) => isThisComputer(computer, gateway));
  useBottomChrome(!chatOpen && !openSession && !pairing);
  if (pairing) {
    // M1.5 → M19: Add a computer opens pairing in place.
    return <PairComputer onBack={() => setPairing(false)} />;
  }
  if (chatOpen) {
    // A shared app opened from Chat needs the classic launcher's app frame.
    return <WebMobileChatScreen onBack={() => setChatOpen(false)} onOpenSharedApp={onClassic} />;
  }
  if (openSession) {
    return (
      <WebMobileSessionScreen
        openSession={openSession}
        sessions={allSessions(data.states)}
        computerLabel={thisComputerLabel}
        onBack={() => openSessionView(null)}
        agents={thisComputer ? { computer: thisComputer, needsYou: data.inbox.needsYou, decisions, now, onOpenChild: openRef } : undefined}
      />
    );
  }

  return (
    <div className="flex h-full min-h-0 flex-col bg-background text-foreground" data-testid="web-mobile-studio">
      <WebMobileOverlays openChat={() => setChatOpen(true)} />
      {tab === "studio" ? (
        <div className="relative flex min-h-0 flex-1 flex-col">
          <StudioTab data={data} now={now} onOpen={open} onNewSession={newSession.show} onAddComputer={() => setPairing(true)} />
          <WebNewSessionSheet
            open={newSession.open}
            computerLabel={thisComputerLabel}
            busy={newSession.busy}
            error={newSession.error}
            onOpenChange={newSession.setOpen}
            onStart={(choice) => void newSession.start(choice)}
          />
          <div data-testid="web-push-overlay" className="pointer-events-none absolute inset-x-0 bottom-0 z-10">
            <WebPushPrePrompt agentStarted={allSessions(data.states).some((session) => Boolean(session.agent))} needsYouNow={needsYouCount(data.inbox) > 0} />
          </div>
        </div>
      ) : null}
      {tab === "inbox" ? <InboxTab data={data} decisions={decisions} now={now} onOpenSession={(computerId, sessionRef) => open({ id: sessionRef, computerId } as StudioSession)} /> : null}
      {tab === "rabbits" ? <RabbitsTab computers={data.computers} /> : null}
      {tab === "brain" ? <BrainTab computers={data.computers} /> : null}
      {tab === "more" ? <WebMobileMoreTab computers={data.computers} gateway={gateway} onClassic={onClassic} onOpenChat={() => setChatOpen(true)} /> : null}
      <WebMobileTabBar active={tab} inboxCount={needsYouCount(data.inbox)} onSelect={setTab} />
    </div>
  );
}

/** `ShellHome`'s mobile branch: Studio v2 when the flags are on, the classic shell otherwise. */
export function useShowWebMobileStudio(enabled: boolean | null): { show: boolean; chooseClassic: () => void } {
  const classic = useMobileShellStore((state) => state.classic);
  const setClassic = useMobileShellStore((state) => state.setClassic);
  return { show: enabled === true && !classic, chooseClassic: () => setClassic(true) };
}
