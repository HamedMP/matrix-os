"use client";
import { useEffect, useState } from "react";
import { provisioningStepsModel, type JourneyStage } from "@matrix-os/contracts/lifecycle";
import { ProvisioningSteps } from "@matrix-os/ui/billing";

/** L4.3 on Web (spec 2792 LC-8): the journey's stage as honest steps, re-evaluated every 15 s. */
export function StudioProvisioningSteps({ stage, startedAt }: { stage: JourneyStage; startedAt: string }) {
  const [now, setNow] = useState(() => new Date());
  useEffect(() => {
    const timer = setInterval(() => setNow(new Date()), 15_000);
    return () => clearInterval(timer);
  }, []);
  return <ProvisioningSteps model={provisioningStepsModel({ stage, startedAt, now })} />;
}
