"use client";

import { useState } from "react";
import { getShellFeatureFlagSource } from "@/lib/posthog-client";
import { getGatewayUrl } from "@/lib/gateway";
import { Blackboard } from "./Blackboard";

/** The blackboard with the shell's gateway and PostHog flag source. */
export function ShellBlackboard() {
  const [featureFlags] = useState(() => getShellFeatureFlagSource());
  const [gatewayUrl] = useState(() => getGatewayUrl());
  return <Blackboard gatewayUrl={gatewayUrl} featureFlags={featureFlags} />;
}
