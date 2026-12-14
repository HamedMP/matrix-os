import { useEffect, useRef } from "react";

import { router } from "../router";
import { useWorld } from "../world";
import { watchChat } from "./live";
import { openNewChat } from "./open";
import { useChatTabs } from "./tabs";

const BackgroundChats = () => {
  const tabs = useChatTabs();
  useEffect(() => {
    for (const tab of tabs) if (tab.open && tab.sessionId) watchChat(tab.sessionId);
  }, [tabs]);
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

  return <BackgroundChats />;
};
