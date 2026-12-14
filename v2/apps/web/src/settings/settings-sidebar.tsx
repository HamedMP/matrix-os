import { SidebarRow } from "@mos/ui/components/sidebar-row";
import { useRouter } from "@tanstack/react-router";
import { ArrowLeft } from "lucide-react";
import { useEffect, useRef } from "react";

import { modifierOf } from "../keyboard/keymap";
import { useWorld } from "../world";
import { backToApp } from "./leave";
import { SettingsNav } from "./settings-nav";

export const SettingsSidebar = () => {
  const router = useRouter();
  const world = useWorld();
  const searchRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.isComposing || modifierOf(event) !== "⌘" || event.code !== "KeyK") return;
      event.preventDefault();
      searchRef.current?.focus();
      searchRef.current?.select();
    };
    window.addEventListener("keydown", onKeyDown, { capture: true });
    return () => window.removeEventListener("keydown", onKeyDown, { capture: true });
  }, []);

  return (
    <nav aria-label="Settings" className="flex w-full flex-col gap-0.5 overflow-y-auto px-2 pt-0.5 pb-2">
      <SidebarRow icon={<ArrowLeft />} label="Back to app" onClick={() => backToApp(router, world)} />
      <SettingsNav searchRef={searchRef} />
    </nav>
  );
};
