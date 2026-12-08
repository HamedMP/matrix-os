"use client";

import { useEffect, useState } from "react";
import { allSessions, needsYouCount, type StudioSession } from "@matrix-os/contracts/mobile";

import { TerminalApp } from "@/components/terminal/TerminalApp";
import { parseTerminalRefKey } from "@/components/terminal/terminal-session-id";
import { getGatewayUrl } from "@/lib/gateway";
import { useMobileShellStore } from "@/stores/mobile-shell-store";
import { WebMobileTabBar } from "../m/TabBar";
import { BackGlyph } from "../m/icons";
import { InboxTab } from "./InboxTab";
import { BrainTab, RabbitsTab } from "./ReachTabs";
import { useWebMobileStoreFlag } from "./use-web-mobile-studio-flag";
import { homeComputer } from "./web-mobile-reach";
import { WebMobileStoreMount } from "./web-mobile-store-mount";
import { PairComputer } from "./PairComputer";
import { StudioTab } from "./StudioTab";
import { useWebDecide, useWebMobileData } from "./use-web-mobile-data";
import { WebMobileOverlays } from "./web-mobile-overlays";
import { createWebTerminal, isThisComputer } from "./web-mobile-data";
import { WebPushPrePrompt } from "../web-push/WebPushPrePrompt";
import { WebPushSettingsRow } from "../web-push/WebPushSettingsRow";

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

const MORE_LINKS = [
  { id: "classic", label: "Classic launcher", detail: "Apps, Chat, Files and Settings as before" },
] as const;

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
  const [moreScreen, setMoreScreen] = useState<"list" | "store" | "pair">("list");
  const storeEnabled = useWebMobileStoreFlag();
  const openInClassic = useMobileShellStore((state) => state.openInClassic);
  // The Store installs on and opens apps from this page's own computer (its launcher is here).
  const storeHome = data.computers.find((computer) => isThisComputer(computer, gateway)) ?? homeComputer(data.computers);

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

  const open = (session: StudioSession) => {
    const computer = data.computers.find((candidate) => candidate.id === session.computerId);
    if (!computer) return;
    // This page talks to its own computer's terminals; another computer opens in its own page, at the session.
    if (isThisComputer(computer, gateway)) {
      openSessionView(`${session.computerId}/${session.id}`);
    } else {
      const target = new URL(computer.baseUrl);
      target.searchParams.set(SESSION_PARAM, session.id);
      window.location.assign(target.toString());
    }
  };

  // M2.1 "+": a new terminal on this page's own computer, opened in place.
  const newTerminal = async (): Promise<boolean> => {
    try {
      const ref = await createWebTerminal(gateway);
      if (!ref || !parseTerminalRefKey(ref)) return false;
      openSessionView(`here/${ref}`);
      void data.refresh();
      return true;
    } catch (error: unknown) {
      console.warn("[web-mobile] new terminal failed", error instanceof Error ? error.name : typeof error);
      return false;
    }
  };

  if (openSession) {
    const sessionId = openSession.slice(openSession.indexOf("/") + 1);
    const listed = allSessions(data.states).find((session) => session.id === sessionId);
    const title = listed ? (listed.agent ? `${listed.name} · ${listed.agent}` : listed.name) : "Terminal";
    return (
      <div className="flex h-full min-h-0 flex-col bg-background">
        <div className="flex items-center gap-2 px-2 pt-[max(env(safe-area-inset-top),8px)]">
          <button type="button" aria-label="Back" onClick={() => openSessionView(null)} className="flex size-11 items-center justify-center">
            <BackGlyph className="size-5" aria-hidden />
          </button>
          <h1 className="min-w-0 truncate text-base font-semibold">{title}</h1>
        </div>
        <div className="min-h-0 flex-1">
          {/* Its own durable layout: never the user's saved layout, and never ephemeral (an ephemeral terminal deletes its tabs on close, ending the session). */}
          <TerminalApp key={sessionId} mobile initialSessionId={sessionId} layoutId={WEB_MOBILE_TERMINAL_LAYOUT} />
        </div>
      </div>
    );
  }

  return (
    <div className="flex h-full min-h-0 flex-col bg-background text-foreground" data-testid="web-mobile-studio">
      <WebMobileOverlays openChat={onClassic} />
      {tab === "studio" ? (
        <div className="relative flex min-h-0 flex-1 flex-col">
          <StudioTab data={data} now={now} onOpen={open} onNewTerminal={newTerminal} />
          <div data-testid="web-push-overlay" className="pointer-events-none absolute inset-x-0 bottom-0 z-10">
            <WebPushPrePrompt agentStarted={allSessions(data.states).some((session) => Boolean(session.agent))} needsYouNow={needsYouCount(data.inbox) > 0} />
          </div>
        </div>
      ) : null}
      {tab === "inbox" ? <InboxTab data={data} decisions={decisions} now={now} onOpenSession={(computerId, sessionRef) => open({ id: sessionRef, computerId } as StudioSession)} /> : null}
      {tab === "rabbits" ? <RabbitsTab computers={data.computers} /> : null}
      {tab === "brain" ? <BrainTab computers={data.computers} /> : null}
      {tab === "more" && moreScreen === "store" && storeHome ? (
        <WebMobileStoreMount
          baseUrl={storeHome.baseUrl}
          onBack={() => setMoreScreen("list")}
          onOpenApp={(path) => openInClassic(path)}
          // swarm-stub: Chat does not take a prompt from Web Mobile yet; Build with Matrix opens Chat.
          onBuildWithMatrix={() => openInClassic("__chat__")}
        />
      ) : null}
      {tab === "more" && moreScreen === "pair" ? <PairComputer onBack={() => setMoreScreen("list")} /> : null}
      {tab === "more" && (moreScreen === "list" || (moreScreen === "store" && !storeHome)) ? (
        <div className="flex flex-1 flex-col overflow-y-auto px-4 pt-[max(env(safe-area-inset-top),12px)]">
          <h1 className="pb-2 text-[30px] font-semibold leading-[41px]">More</h1>
          <h2 className="pt-2 text-xs font-medium text-muted-foreground">Computers</h2>
          <button type="button" onClick={() => setMoreScreen("pair")} className="flex min-h-[60px] flex-col justify-center text-left">
            <span className="text-base">Add a computer</span>
            <span className="text-xs text-muted-foreground">Pair a laptop, server or Pi with its code</span>
          </button>
          <h2 className="pt-2 text-xs font-medium text-muted-foreground">Notifications</h2>
          <WebPushSettingsRow />
          <h2 className="pt-4 text-xs font-medium text-muted-foreground">Apps</h2>
          {storeEnabled && storeHome ? (
            <button type="button" onClick={() => setMoreScreen("store")} className="flex min-h-[60px] flex-col justify-center text-left">
              <span className="text-base">Store</span>
              <span className="text-xs text-muted-foreground">Free apps for your computer</span>
            </button>
          ) : null}
          {MORE_LINKS.map((link) => (
            <button key={link.id} type="button" onClick={onClassic} className="flex min-h-[60px] flex-col justify-center text-left">
              <span className="text-base">{link.label}</span>
              <span className="text-xs text-muted-foreground">{link.detail}</span>
            </button>
          ))}
        </div>
      ) : null}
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
