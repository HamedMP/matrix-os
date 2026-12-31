"use client";

import { useSyncExternalStore } from "react";
import { AppPermissionPrompt } from "@matrix-os/ui/app-os";
import { readAppPermissionPrompt, subscribeAppPermissionPrompt } from "@/lib/app-os-approvals";

const onServer = () => null;

/** Mounted once per page, outside every app frame. The modal dialog draws above all shell layers. */
export function AppPermissionPromptHost() {
  const prompt = useSyncExternalStore(subscribeAppPermissionPrompt, readAppPermissionPrompt, onServer);
  return prompt ? <AppPermissionPrompt request={prompt.request} onDecision={prompt.decide} /> : null;
}
