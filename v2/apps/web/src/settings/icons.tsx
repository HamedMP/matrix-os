import { Bell, Keyboard, Package, Palette, WandSparkles } from "lucide-react";
import type { ReactNode } from "react";

import type { SettingsPageId } from "./pages";

export const pageIcons: Readonly<Record<SettingsPageId, ReactNode>> = {
  appearance: <Palette />,
  keyboard: <Keyboard />,
  notifications: <Bell />,
  agents: <WandSparkles />,
  about: <Package />,
};
