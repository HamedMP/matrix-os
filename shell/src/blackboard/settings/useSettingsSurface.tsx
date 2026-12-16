"use client";

/**
 * The board while the Settings view is open (spec 2797 → Today's Matrix,
 * rebuilt with views): the owner's Settings view is drawn without any node
 * that names a protected section, beside the host-drawn protected part.
 */
import { useMemo, type ReactNode } from "react";
import type { BlackboardView } from "@matrix-os/contracts/blackboard";
import { useOpenView } from "../host/open-view";
import { ProtectedSettings } from "./ProtectedSettings";
import { settingsViewForDrawing } from "./protected";

export interface SettingsSurface {
  /** The view to draw: the Settings view without protected look-alikes, or the view as is. */
  view: BlackboardView | null;
  /** True while the Settings view is open, even when it draws nothing. */
  open: boolean;
  /** The protected part, for the host layer; null when Settings is not open. */
  panel: ReactNode;
  wrap(views: ReactNode): ReactNode;
}

export function useSettingsSurface(view: BlackboardView | null): SettingsSurface {
  const open = useOpenView((state) => state.opened?.builtin === "settings");
  const drawn = useMemo(() => (open && view ? settingsViewForDrawing(view).view : view), [open, view]);
  return {
    view: drawn,
    open,
    panel: open ? <ProtectedSettings /> : null,
    wrap: (views) => (open ? <div className="bb-settings-view">{views}</div> : views),
  };
}
