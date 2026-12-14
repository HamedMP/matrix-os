import { ChatError } from "@mos/client/chat";
import { useEffect, useRef } from "react";

import { router } from "../router";
import { useWorld } from "../world";
import { chats, watchChat } from "./live";
import { openNewChat, thisComputer } from "./open";
import { DispatchQueues } from "./queue-view";
import { adoptSessions, useChatTabs } from "./tabs";

const BackgroundChats = () => {
  const tabs = useChatTabs();
  const computer = thisComputer(useWorld());
  const computerId = computer?.id;
  useEffect(() => {
    for (const tab of tabs) if (tab.open && tab.sessionId) watchChat(tab.sessionId);
  }, [tabs]);
  useEffect(() => {
    if (!computerId || chats.availability !== "available") return;
    let live = true;
    chats.listSessions(computerId).then(
      (sessions) => {
        if (live) adoptSessions(sessions);
      },
      (error: unknown) => {
        if (!(error instanceof ChatError)) throw error;
        console.warn("chat: could not list chats", error.reason);
      },
    );
    return () => {
      live = false;
    };
  }, [computerId]);
  return null;
};

export const ChatKeys = () => {
  const world = useWorld();
  const latest = useRef(world);

  useEffect(() => {
    latest.current = world;
  }, [world]);

  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      const mod = event.metaKey || event.ctrlKey;
      if (!mod || event.shiftKey || event.altKey || event.code !== "KeyN" || event.repeat) return;
      event.preventDefault();
      openNewChat(router, latest.current);
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);

  return (
    <>
      <BackgroundChats />
      <DispatchQueues />
    </>
  );
};
