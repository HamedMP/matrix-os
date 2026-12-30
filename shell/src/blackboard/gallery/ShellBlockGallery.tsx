"use client";

import { useState } from "react";
import { getShellFeatureFlagSource } from "@/lib/posthog-client";
import { BlockGallery } from "./BlockGallery";

/** The gallery with the shell's PostHog flag source; without PostHog (local dev, self-hosted) it shows. */
export function ShellBlockGallery() {
  const [featureFlags] = useState(() => getShellFeatureFlagSource());
  return <BlockGallery featureFlags={featureFlags} />;
}
