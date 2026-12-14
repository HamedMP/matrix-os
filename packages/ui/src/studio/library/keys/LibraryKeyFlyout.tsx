"use client";

import { Flyout } from "../ui/Controls.js";
import { Keys, type KeysProps } from "./Keys.js";
import { Settings, type SettingsProps } from "./Settings.js";
import "./keys.css";

export interface LibraryKeyFlyoutProps extends KeysProps, SettingsProps {
  panel: "keys" | "settings";
  anchor: HTMLElement;
  open?: boolean;
}

export function LibraryKeyFlyout({ panel, anchor, open, onClose, ...options }: LibraryKeyFlyoutProps) {
  return <Flyout anchor={anchor} open={open} label={panel === "keys" ? "Keyboard shortcuts" : "Studio settings"}
    className="st-lib-key-flyout" onClose={onClose}>
    {panel === "keys" ? <Keys onClose={onClose} {...options} /> : <Settings onClose={onClose} {...options} />}
  </Flyout>;
}
