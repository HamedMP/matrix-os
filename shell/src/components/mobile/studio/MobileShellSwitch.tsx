"use client";

import type { ComponentProps } from "react";

import { MobileShell } from "../MobileShell";
import { WebMobileStudio, useShowWebMobileStudio } from "./WebMobileStudio";
import { useWebMobileStudioFlag } from "./use-web-mobile-studio-flag";

/** Web Mobile entry: Studio v2 behind its flags, the classic launcher otherwise (spec 2794 A6). */
export function MobileShellSwitch(props: ComponentProps<typeof MobileShell>) {
  const enabled = useWebMobileStudioFlag();
  const { show, chooseClassic } = useShowWebMobileStudio(enabled);
  // A shared terminal, shared chat or requested app opens where it is supported: the classic launcher.
  const launchRequest = Boolean(props.launchAppPath) || Boolean(props.sharedTerminalScopeId);
  if (show && !launchRequest) return <WebMobileStudio onClassic={chooseClassic} />;
  return <MobileShell {...props} />;
}
