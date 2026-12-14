import { IconButton } from "@mos/ui/components/icon-button";
import { PanelBottom, PanelRight } from "lucide-react";
import { useEffect } from "react";

import { toggleMaximized, togglePanel, usePanel, usePanelLayout } from "./state";

export const PanelToggle = ({ chatId }: { chatId: string }) => {
  const panel = usePanel(chatId);
  const layout = usePanelLayout();
  return (
    <IconButton
      size="sm"
      label="Toggle side panel ⌘⌥B"
      icon={layout.dock === "right" ? <PanelRight /> : <PanelBottom />}
      active={panel.open}
      onClick={() => togglePanel(chatId)}
    />
  );
};

export const usePanelKeys = (chatId: string) => {
  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (!(event.metaKey || event.ctrlKey) || !event.altKey || event.shiftKey || event.repeat) return;
      if (event.code === "KeyB") togglePanel(chatId);
      else if (event.code === "KeyE") toggleMaximized(chatId);
      else return;
      event.preventDefault();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [chatId]);
};
