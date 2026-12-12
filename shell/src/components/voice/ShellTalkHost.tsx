"use client";

import { useCallback, useEffect, useRef } from "react";
import { useDesktopMode } from "@/stores/desktop-mode";
import { useShellMatrixAgentEnabled } from "../matrix-agent/use-shell-matrix-agent-enabled";
import { ShellTalkLayer } from "./ShellTalkLayer";

type WebSurface = "web_desktop" | "web_canvas" | "web_mobile";

/** The one Web talk host, above ShellHome's Desktop/Mobile switch (behind studio_v2_voice). */
export function ShellTalkHost({ isMobile }: { isMobile: boolean }) {
  const enabled = useShellMatrixAgentEnabled();
  const canvas = useDesktopMode((state) => state.mode === "canvas");
  const current = useRef<WebSurface>("web_desktop");
  useEffect(() => { current.current = isMobile ? "web_mobile" : canvas ? "web_canvas" : "web_desktop"; }, [isMobile, canvas]);
  // Read at each session start, so a resize or rotation keeps the conversation and labels the next one right.
  const surface = useCallback((): WebSurface => current.current, []);
  if (!enabled) return null;
  return <ShellTalkLayer surface={surface} />;
}
