"use client";

import { useState } from "react";
import { resolveSettingsSectionId, SettingsFrame, type SettingsFrameProps } from "@matrix-os/ui/settings";
import type { ShellSettingsContext } from "./studio-settings-pages";
import { useIntegrationsData } from "./sections/use-integrations-data";

/** Connect apps and MCP share one load and socket subscription until Settings closes. */
export function StudioSettingsFrame({ context, ...props }: Omit<SettingsFrameProps, "context"> & { context: ShellSettingsContext }) {
  const page = resolveSettingsSectionId(props.activeId);
  const usesIntegrations = page === "integrations" || page === "mcp";
  const [visitedIntegrations, setVisitedIntegrations] = useState(false);
  if (context.open && usesIntegrations && !visitedIntegrations) setVisitedIntegrations(true);
  const integrations = useIntegrationsData(context.open && (usesIntegrations || visitedIntegrations));
  return <SettingsFrame {...props} context={{ ...context, integrations }} />;
}
